#if os(iOS)
import CoreFoundation
import CryptoKit
import Foundation
import Network
import Darwin

/// The controller page and socket share one ephemeral port on the Wi-Fi interface.
final class CompanionControllers {
    private final class Pairing {
        let token = Data((0..<18).map { _ in UInt8.random(in: .min ... .max) }).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        let expires = ProcessInfo.processInfo.systemUptime + 120
        var client: NWConnection?
        var sequence: Int64 = 0
        var rateStart = ProcessInfo.processInfo.systemUptime
        var rate = 0
    }

    private final class Client {
        let connection: NWConnection
        var data = Data()
        var slot: Int?
        var pair: Pairing?
        init(_ connection: NWConnection) { self.connection = connection }
    }

    private let queue = DispatchQueue(label: "app.ether.vela.companions")
    private let listener: NWListener
    private let address: String
    private let configuration: Any?
    private let minimumSlot: Int
    private let maximumSlot: Int
    private let assets: [String: Data]
    private let emit: ([String: Any]) -> Void
    private var slots: [Int: Pairing] = [:]
    private var clients: [ObjectIdentifier: Client] = [:]
    private var stopped = false
    private var onReady: ((Bool) -> Void)?

    init?(hints: [String: Any], ready: @escaping (Bool) -> Void, emit: @escaping ([String: Any]) -> Void) {
        guard let address = Self.lanAddress(), let minimum = hints["firstSlot"] as? Int, (2...16).contains(minimum),
              let maximum = hints["lastSlot"] as? Int, (minimum...16).contains(maximum),
              let files = hints["assets"] as? [String: String], files.count <= 17, files["index.html"] != nil else { return nil }
        var resources: [String: Data] = [:]
        for (name, contents) in files {
            guard name == "index.html" || name.range(of: #"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.(css|js|mjs|json|svg)$"#, options: .regularExpression) != nil,
                  contents.utf8.count <= 96 * 1024 else { return nil }
            resources[name] = Data(contents.utf8)
        }
        guard resources.values.reduce(0, { $0 + $1.count }) <= 384 * 1024 else { return nil }
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .init(address), port: .any)
        parameters.requiredInterfaceType = .wifi
        guard let listener = try? NWListener(using: parameters) else { return nil }
        self.listener = listener
        self.address = address
        self.minimumSlot = minimum
        self.maximumSlot = maximum
        self.configuration = hints["configuration"]
        self.assets = resources
        self.emit = emit
        self.onReady = ready
        listener.newConnectionHandler = { [weak self] in self?.accept($0) ?? $0.cancel() }
        listener.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready: self.completeReady(true)
            case .failed, .cancelled: self.completeReady(false)
            default: break
            }
        }
        listener.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 4) { [weak self] in self?.completeReady(false) }
    }

    private func completeReady(_ ready: Bool) {
        guard let callback = onReady else { return }
        onReady = nil
        if !ready { listener.cancel() }
        DispatchQueue.main.async { callback(ready) }
    }

    private var authority: String { "\(address):\(listener.port?.rawValue ?? 0)" }
    private var origin: String { "http://\(authority)" }

    func reserve(_ slot: Int, completion: @escaping (String?) -> Void) {
        queue.async {
            guard !self.stopped, self.listener.port != nil, (self.minimumSlot...self.maximumSlot).contains(slot) else {
                DispatchQueue.main.async { completion(nil) }
                return
            }
            self.remove(slot)
            let pair = Pairing()
            self.slots[slot] = pair
            let url = "\(self.origin)/companion/\(pair.token)/"
            DispatchQueue.main.async { completion(url) }
        }
    }

    func revoke(_ slot: Int) { queue.async { self.remove(slot) } }

    func close() {
        queue.async {
            guard !self.stopped else { return }
            self.stopped = true
            self.listener.cancel()
            for slot in Array(self.slots.keys) { self.remove(slot) }
            for client in self.clients.values { client.connection.cancel() }
            self.clients.removeAll()
        }
    }

    private func remove(_ slot: Int) {
        if let pair = slots.removeValue(forKey: slot), let connection = pair.client {
            connection.cancel()
            sendInput(["type": "left", "slot": slot])
        }
    }

    private func sendInput(_ message: [String: Any]) { DispatchQueue.main.async { self.emit(message) } }

    private func accept(_ connection: NWConnection) {
        guard !stopped, clients.count < 8 else { connection.cancel(); return }
        let client = Client(connection)
        let id = ObjectIdentifier(connection)
        clients[id] = client
        connection.stateUpdateHandler = { [weak self, weak client] state in
            guard let self, let client else { return }
            switch state {
            case .ready: self.receive(client)
            case .failed, .cancelled: self.end(client)
            default: break
            }
        }
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 5) { [weak self, weak client] in
            if let client, client.slot == nil { self?.end(client) }
        }
    }

    private func end(_ client: Client) {
        guard clients.removeValue(forKey: ObjectIdentifier(client.connection)) != nil else { return }
        if let slot = client.slot, slots[slot] === client.pair { remove(slot) }
        client.connection.cancel()
    }

    private func receive(_ client: Client) {
        client.connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self, weak client] chunk, _, complete, error in
            guard let self, let client else { return }
            if let chunk { client.data.append(chunk) }
            if error != nil || complete || client.data.count > (client.slot == nil ? 8192 : 32768) {
                self.end(client)
                return
            }
            if client.slot == nil {
                let separator = Data([13, 10, 13, 10])
                if let end = client.data.range(of: separator) {
                    let head = String(decoding: client.data[..<end.lowerBound], as: UTF8.self)
                    client.data.removeSubrange(..<end.upperBound)
                    if self.request(head, client) { self.receive(client) }
                } else { self.receive(client) }
            } else if self.messages(client) {
                self.receive(client)
            }
        }
    }

    private func request(_ head: String, _ client: Client) -> Bool {
        let lines = head.components(separatedBy: "\r\n")
        let first = lines.first?.split(separator: " ") ?? []
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let divider = line.firstIndex(of: ":") else { self.end(client); return false }
            let key = line[..<divider].lowercased()
            guard headers[key] == nil else { self.end(client); return false }
            headers[key] = line[line.index(after: divider)...].trimmingCharacters(in: .whitespaces)
        }
        guard first.count == 3, first[0] == "GET", first[2] == "HTTP/1.1", headers["host"] == authority,
              first[1].range(of: "^/companion/[A-Za-z0-9_-]{24}(/([A-Za-z0-9][A-Za-z0-9_.-]{0,70})?)?$", options: .regularExpression) != nil else {
            reply(client, "404 Not Found")
            return false
        }
        let parts = first[1].split(separator: "/")
        let token = String(parts[1])
        guard let (slot, pair) = slots.first(where: { $0.value.token == token && $0.value.expires > ProcessInfo.processInfo.systemUptime }) else {
            reply(client, "404 Not Found")
            return false
        }
        if first[1] == "/companion/\(token)" {
            reply(client, "307 Temporary Redirect", extra: "Location: /companion/\(token)/\r\n")
            return false
        }
        let name = parts.count == 3 ? String(parts[2]) : "index.html"
        if name != "socket" {
            guard let body = assets[name] else { reply(client, "404 Not Found"); return false }
            let extensionName = name.split(separator: ".").last.map(String.init) ?? ""
            let types = ["html": "text/html", "js": "text/javascript", "mjs": "text/javascript", "css": "text/css", "svg": "image/svg+xml"]
            let type = types[extensionName] ?? "application/json"
            reply(client, "200 OK", body: body, extra: "Content-Type: \(type); charset=utf-8\r\n")
            return false
        }
        guard pair.client == nil, headers["origin"] == origin, headers["upgrade"]?.lowercased() == "websocket",
              headers["connection"]?.lowercased().split(separator: ",").contains(where: {
                  $0.trimmingCharacters(in: .whitespaces) == "upgrade"
              }) == true, headers["sec-websocket-version"] == "13", let key = headers["sec-websocket-key"],
              let decoded = Data(base64Encoded: key), decoded.count == 16 else {
            reply(client, "403 Forbidden")
            return false
        }
        pair.client = client.connection
        client.slot = slot
        client.pair = pair
        let accept = Data(Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8))).base64EncodedString()
        let response = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
        client.connection.send(content: Data(response.utf8), completion: .idempotent)
        var greeting: [String: Any] = ["type": "joined", "slot": slot]
        if let configuration { greeting["configuration"] = configuration }
        let joined = (try? JSONSerialization.data(withJSONObject: greeting)) ?? Data()
        frame(client, 1, joined)
        sendInput(["type": "joined", "slot": slot])
        return messages(client)
    }

    private func reply(_ client: Client, _ status: String, body: Data = Data(), extra: String = "") {
        let headers = "HTTP/1.1 \(status)\r\nConnection: close\r\nContent-Length: \(body.count)\r\nCache-Control: no-store\r\n" +
            "Referrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n" +
            "Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src ws://\(authority); frame-ancestors 'none'\r\n" +
            extra + "\r\n"
        client.connection.send(content: Data(headers.utf8) + body, completion: .contentProcessed { [weak self, weak client] _ in
            if let client { self?.end(client) }
        })
    }

    private func frame(_ client: Client, _ code: UInt8, _ bytes: Data) {
        let length = bytes.count
        let head: [UInt8] = length < 126 ? [128 | code, UInt8(length)] :
            [128 | code, 126, UInt8(length >> 8), UInt8(length & 255)]
        client.connection.send(content: Data(head) + bytes, completion: .idempotent)
    }

    private func messages(_ client: Client) -> Bool {
        while client.data.count >= 2 {
            let base = client.data.startIndex
            let first = client.data[base], second = client.data[base + 1]
            guard first & 0xf0 == 128, second & 128 == 128 else { end(client); return false }
            let code = first & 15
            var size = Int(second & 127)
            var header = 2
            if size == 127 { end(client); return false }
            if size == 126 {
                if client.data.count < 4 { return true }
                header = 4
                size = Int(client.data[base + 2]) * 256 + Int(client.data[base + 3])
            }
            guard size <= 1024, code < 8 || size <= 125 else { end(client); return false }
            let endIndex = header + 4 + size
            if client.data.count < endIndex { return true }
            let mask = Array(client.data[(base + header)..<(base + header + 4)])
            let bytes = Data(client.data[(base + header + 4)..<(base + endIndex)].enumerated().map { $0.element ^ mask[$0.offset % 4] })
            client.data.removeFirst(endIndex)
            switch code {
            case 1:
                guard validInput(bytes, client) else { end(client); return false }
            case 9: frame(client, 10, bytes)
            case 10: break
            default: end(client); return false
            }
        }
        return true
    }

    private func validInput(_ data: Data, _ client: Client) -> Bool {
        guard let slot = client.slot, let pair = client.pair, slots[slot] === pair else { return false }
        let now = ProcessInfo.processInfo.systemUptime
        if now - pair.rateStart >= 1 { pair.rateStart = now; pair.rate = 0 }
        pair.rate += 1
        if pair.rate > 300 { return false }
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let number = json["seq"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue == Double(number.int64Value), number.int64Value > pair.sequence,
              number.int64Value <= 9_007_199_254_740_991 else { return true }
        let seq = number.int64Value
        if json["type"] as? String == "button", let button = json["button"] as? String, !button.isEmpty, button.count <= 64,
           let down = json["down"] as? NSNumber, CFGetTypeID(down) == CFBooleanGetTypeID() {
            sendInput(["slot": slot, "seq": seq, "type": "button", "button": button, "down": down.boolValue])
        } else if json["type"] as? String == "axis",
                  let axis = json["axis"] as? String, ["lx", "ly", "rx", "ry"].contains(axis),
                  let amount = json["value"] as? NSNumber, CFGetTypeID(amount) != CFBooleanGetTypeID(),
                  (-1...1).contains(amount.doubleValue) {
            sendInput(["slot": slot, "seq": seq, "type": "axis", "axis": axis, "value": amount.doubleValue])
        } else { return true }
        pair.sequence = seq
        return true
    }

    private static func lanAddress() -> String? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return nil }
        defer { freeifaddrs(list) }
        var next = list
        while let current = next {
            defer { next = current.pointee.ifa_next }
            let item = current.pointee
            guard String(cString: item.ifa_name) == "en0", let address = item.ifa_addr,
                  address.pointee.sa_family == UInt8(AF_INET) else { continue }
            var name = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(address, socklen_t(address.pointee.sa_len), &name, socklen_t(name.count), nil, 0, NI_NUMERICHOST) == 0 {
                let ip = String(cString: name)
                if ip.range(of: "^(10\\.|192\\.168\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.|169\\.254\\.)", options: .regularExpression) != nil { return ip }
            }
        }
        return nil
    }
}
#endif
