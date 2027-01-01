// Header-bearing media stays in Vela's transport. Aether receives bytes, never credentials.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Same media read policy as web/engine/read-retry.ts and Android MediaFailure.kt.
func transientMediaHTTPStatus(_ status: Int) -> Bool {
    status == 408 || status == 429 || (500...599).contains(status)
}

// CoreMedia can report a negative framework code with the HTTP status in the error comment.
func mediaHTTPStatus(code: Int?, comment: String?) -> Int? {
    if let code, (400...599).contains(code) { return code }
    guard let comment,
          let status = comment.range(of: #"\bHTTP(?:/\d+(?:\.\d+)?)?\s+[45]\d{2}\b"#, options: .regularExpression)
    else { return nil }
    return Int(comment[status].suffix(3))
}

let mediaReadRetryBudget: TimeInterval = 60

func mediaRetryWait(attempt: Int, elapsed: TimeInterval, retryAfter: TimeInterval?, live: Bool = false) -> TimeInterval? {
    let delays: [TimeInterval] = [1, 2, 4, 8, 15, 15, 15]
    guard live || delays.indices.contains(attempt) else { return nil }
    let delay = live ? (attempt == 0 ? 1 : 2) : delays[attempt]
    let wait = max(delay, retryAfter ?? 0)
    return wait <= mediaReadRetryBudget - elapsed ? wait : nil
}

/// A file body that broke off is asked for again at once, then after short pauses. Giving up means
/// that the file was lost. Same rule as `ReadOutage` in web/engine/read-retry.ts.
func mediaCutWait(attempt: Int, elapsed: TimeInterval) -> TimeInterval? {
    let delays: [TimeInterval] = [0, 0.25, 0.5, 1]
    return elapsed < 20 ? delays[min(attempt, delays.count - 1)] : nil
}

let mediaCutError = "VelaMediaCut"

/// The failures that asking again can cure.
func transientMediaRead(_ failure: NSError) -> Bool {
    failure.domain == mediaCutError || (failure.domain == "VelaMediaHTTP"
        ? transientMediaHTTPStatus(failure.code)
        : failure.domain == NSURLErrorDomain && [-1001, -1004, -1005, -1009].contains(failure.code))
}

func mediaRetryAfter(_ value: String?, now: Date = Date()) -> TimeInterval? {
    guard let raw = value?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
    if raw.utf8.allSatisfy({ (48...57).contains($0) }) { return Double(raw) ?? .infinity }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss z"
    return formatter.date(from: raw).map { max(0, $0.timeIntervalSince(now)) }
}

struct ScopedMediaResponse {
    let data: Data
    let totalSize: Int64?
    let subtitleComplete: Bool
    let http: HTTPURLResponse
}

func originalResponseTruncated(expectedLength: Int?, receivedLength: Int) -> Bool {
    guard let expectedLength else { return false }
    return receivedLength < expectedLength
}

/// Media bytes received through the scoped transport, as they arrive (the snapshot's loadProgress).
final class ReceivedBytes: @unchecked Sendable {
    private let lock = NSLock()
    private var count: Int64 = 0
    private var lost = false
    private var refusal: Int?
    func add(_ bytes: Int) { lock.lock(); count += Int64(bytes); lock.unlock() }
    func markOriginalLost() { lock.lock(); lost = true; lock.unlock() }
    var total: Int64 { lock.lock(); defer { lock.unlock() }; return count }
    var originalLost: Bool { lock.lock(); defer { lock.unlock() }; return lost }
    func markRefused(_ status: Int) { lock.lock(); refusal = status; lock.unlock() }
    var refusedStatus: Int? { lock.lock(); defer { lock.unlock() }; return refusal }
}

/// Owns the connection pool for a media reader. Delegate state belongs to each task.
final class ScopedMediaHTTP: @unchecked Sendable {
    static let auxiliary = ScopedMediaHTTP()
    private let delegate = Delegate()
    private let session: URLSession

    init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 20
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: queue)
    }

    deinit { session.invalidateAndCancel() }

    fileprivate func task(for request: URLRequest, operation: ScopedMediaRequest) -> URLSessionDataTask {
        let task = session.dataTask(with: request)
        delegate.lock.lock()
        delegate.operations[task.taskIdentifier] = operation
        delegate.lock.unlock()
        return task
    }

    private final class Delegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
        let lock = NSLock()
        var operations: [Int: ScopedMediaRequest] = [:]

        private func operation(for task: URLSessionTask, remove: Bool = false) -> ScopedMediaRequest? {
            lock.lock()
            defer { lock.unlock() }
            return remove ? operations.removeValue(forKey: task.taskIdentifier) : operations[task.taskIdentifier]
        }

        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(operation(for: task)?.redirect(to: request))
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
            guard let operation = operation(for: dataTask) else { completionHandler(.cancel); return }
            operation.receive(response, completionHandler: completionHandler)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            operation(for: dataTask)?.receive(data, task: dataTask)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            operation(for: task, remove: true)?.complete(error)
        }
    }
}

final class ScopedMediaRequest: @unchecked Sendable {
    private let url: URL
    private let access: VelaMediaAuth?
    private let offset: Int64?
    private let count: Int
    private let received: ReceivedBytes?
    private let lock = NSLock()
    private let finished = DispatchSemaphore(value: 0)
    private var task: URLSessionDataTask?
    private var cancelled = false
    private var droppedHeaders: Bool
    private let auxiliary: Bool
    private let followsCrossOriginRedirects: Bool
    /// The strong tag of the file whose missing bytes are asked for again.
    private let revision: String?
    private var http: HTTPURLResponse?
    private var body = Data()
    private var totalSize: Int64?
    private var subtitleComplete = false
    private var expectedLength: Int?
    private var failure: Error?

    init(url: URL, access: VelaMediaAuth?, offset: Int64?, count: Int, received: ReceivedBytes? = nil,
         auxiliary: Bool = false, followsCrossOriginRedirects: Bool = true, revision: String? = nil) {
        self.revision = revision
        self.auxiliary = auxiliary
        self.followsCrossOriginRedirects = followsCrossOriginRedirects
        droppedHeaders = access?.headers(for: url).isEmpty != false
        self.url = url
        self.access = access
        self.offset = offset
        self.count = count
        self.received = received
    }

    func run(in transport: ScopedMediaHTTP = .auxiliary) throws -> ScopedMediaResponse {
        guard mediaHTTPOrigin(url) != nil, (offset ?? 0) >= 0, count > 0, (offset ?? 0) <= Int64.max - Int64(count) else { throw URLError(.badURL) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        for (name, value) in access?.headers(for: url) ?? [:] { request.setValue(value, forHTTPHeaderField: name) }
        if let offset { request.setValue("bytes=\(offset)-\(offset + Int64(count) - 1)", forHTTPHeaderField: "Range") }
        if let revision { request.setValue(revision, forHTTPHeaderField: "If-Range") }
        let task = transport.task(for: request, operation: self)
        lock.lock()
        self.task = task
        let stopped = cancelled
        lock.unlock()
        if stopped { task.cancel(); throw URLError(.cancelled) }
        task.resume()
        if finished.wait(timeout: .now() + 21) == .timedOut {
            cancel()
            throw URLError(.timedOut)
        }
        lock.lock()
        defer { lock.unlock() }
        if let failure { throw failure }
        if cancelled { throw URLError(.cancelled) }
        guard let http else { throw URLError(.badServerResponse) }
        return ScopedMediaResponse(data: body, totalSize: totalSize, subtitleComplete: subtitleComplete, http: http)
    }

    func cancel() {
        lock.lock()
        cancelled = true
        let task = task
        lock.unlock()
        task?.cancel()
    }

    fileprivate func redirect(to request: URLRequest) -> URLRequest? {
        guard let target = request.url, let targetOrigin = mediaHTTPOrigin(target),
              followsCrossOriginRedirects || targetOrigin == mediaHTTPOrigin(url) else { return nil }
        var next = request
        // URLSession copies custom headers on redirect. Strip ALL grant fields, not a list
        // of token spellings, and never restore them after the chain has left its scope.
        for name in (access?.fields ?? [:]).keys { next.setValue(nil, forHTTPHeaderField: name) }
        let scoped = access?.headers(for: target) ?? [:]
        droppedHeaders = droppedHeaders || scoped.isEmpty
        if !droppedHeaders {
            for (name, value) in scoped { next.setValue(value, forHTTPHeaderField: name) }
        }
        if let offset { next.setValue("bytes=\(offset)-\(offset + Int64(count) - 1)", forHTTPHeaderField: "Range") }
        return next
    }

    fileprivate func receive(_ response: URLResponse,
                             completionHandler: (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            reject(URLError(.badServerResponse), completionHandler)
            return
        }
        self.http = http
        if auxiliary {
            guard (200..<300).contains(http.statusCode) else {
                reject(URLError(.badServerResponse), completionHandler)
                return
            }
            checkResponseLimit(response, completionHandler)
            return
        }
        let range = http.value(forHTTPHeaderField: "Content-Range") ?? ""
        if let tail = range.split(separator: "/").last { totalSize = Int64(tail) }
        if http.statusCode == 409 && http.value(forHTTPHeaderField: "X-Ether-Playback-Error") == "original_lost" {
            received?.markOriginalLost()
            reject(NSError(domain: "VelaOriginalLost", code: 1), completionHandler)
            return
        }
        if http.statusCode == 416, let totalSize, let offset, offset >= totalSize {
            completionHandler(.allow)
            return
        }
        guard (http.statusCode == 206 && offset != nil) || (http.statusCode == 200 && (offset ?? 0) == 0) else {
            if http.statusCode == 401 || http.statusCode == 403 { received?.markRefused(http.statusCode) }
            let retryAfter = mediaRetryAfter(http.value(forHTTPHeaderField: "Retry-After"))
            reject(NSError(domain: "VelaMediaHTTP", code: http.statusCode,
                           userInfo: retryAfter.map { ["retryAfter": $0] }), completionHandler)
            return
        }
        subtitleComplete = http.statusCode == 200 && http.value(forHTTPHeaderField: "X-Ether-Subtitle-Complete") == "1"
        if http.statusCode == 206 {
            let start = range.dropFirst("bytes ".count).split(separator: "-").first.flatMap { Int64($0) }
            guard range.hasPrefix("bytes "), start == offset else {
                reject(URLError(.badServerResponse), completionHandler)
                return
            }
            if response.expectedContentLength >= 0 { expectedLength = Int(response.expectedContentLength) }
        } else if response.expectedContentLength >= 0 {
            totalSize = response.expectedContentLength
            expectedLength = Int(response.expectedContentLength)
        }
        checkResponseLimit(response, completionHandler)
    }

    private func checkResponseLimit(_ response: URLResponse, _ completionHandler: (URLSession.ResponseDisposition) -> Void) {
        guard response.expectedContentLength <= Int64(count) else {
            reject(URLError(.dataLengthExceedsMaximum), completionHandler)
            return
        }
        completionHandler(.allow)
    }

    private func reject(_ error: Error, _ completion: (URLSession.ResponseDisposition) -> Void) {
        lock.lock(); failure = error; lock.unlock()
        completion(.cancel)
    }

    fileprivate func receive(_ data: Data, task: URLSessionDataTask) {
        lock.lock()
        let oversized = failure != nil || data.count > count - body.count
        if oversized { failure = URLError(.dataLengthExceedsMaximum) }
        else { body.append(data) }
        lock.unlock()
        if oversized { task.cancel() } else { received?.add(data.count) }
    }

    fileprivate func complete(_ error: Error?) {
        lock.lock()
        // A seek cancels a half-read body too; that says nothing about the file.
        if failure == nil, !cancelled, (error as? URLError)?.code != .cancelled,
           originalResponseTruncated(expectedLength: expectedLength, receivedLength: body.count) {
            failure = NSError(domain: mediaCutError, code: 1)
        } else if failure == nil { failure = error }
        lock.unlock()
        finished.signal()
    }
}

/// Aether's demux thread reads bounded HTTP ranges through Vela's media-access policy.
final class ScopedMediaByteReader: @unchecked Sendable {
    private let url: URL
    private let access: VelaMediaAuth
    private let received: ReceivedBytes?
    private let lock = NSLock()
    private var operation: ScopedMediaRequest?
    private var closed = false
    private var interrupted = false
    private var hasRead = false
    private var cancellationEpoch: UInt64 = 0
    private var position: Int64 = 0
    private var totalSize: Int64?
    private var cache = Data()
    private var cacheStart: Int64 = 0
    // Only the reading thread uses the tag.
    private var revision: String?
    private let live: Bool
    private let transport: ScopedMediaHTTP
    var discImageProbeEnabled: Bool { false }

    init(url: URL, access: VelaMediaAuth, received: ReceivedBytes? = nil, live: Bool = false,
         transport: ScopedMediaHTTP = ScopedMediaHTTP()) {
        self.transport = transport
        self.url = url
        self.access = access
        self.received = received
        self.live = live
    }

    private func fetch(at offset: Int64, count: Int, epoch: UInt64) throws -> ScopedMediaResponse {
        let began = ProcessInfo.processInfo.systemUptime
        var attempt = 0
        var cut = false
        while true {
            do {
                let response = try fetchOnce(at: offset, count: count, epoch: epoch, revision: attempt > 0 ? revision : nil)
                if let tag = response.http.value(forHTTPHeaderField: "ETag") { revision = tag.hasPrefix("W/") ? nil : tag }
                return response
            } catch {
                let failure = error as NSError
                if failure.domain == mediaCutError, !live { cut = true }
                let elapsed = ProcessInfo.processInfo.systemUptime - began
                guard transientMediaRead(failure) else {
                    // The answer to the missing bytes shows another file, or none.
                    if cut, failure.domain == "VelaMediaHTTP" { received?.markOriginalLost() }
                    throw error
                }
                // A connection that drops before its answer is asked again at once, too.
                let dropped = failure.domain == NSURLErrorDomain && failure.code == -1005 && attempt == 0
                guard let wait = cut || dropped ? mediaCutWait(attempt: attempt, elapsed: elapsed)
                    : mediaRetryWait(attempt: attempt, elapsed: elapsed,
                                     retryAfter: failure.userInfo["retryAfter"] as? TimeInterval, live: live) else {
                    if cut { received?.markOriginalLost() }
                    throw error
                }
                attempt += 1
                let until = ProcessInfo.processInfo.systemUptime + wait
                repeat {
                    lock.lock()
                    let stopped = closed || interrupted || epoch != cancellationEpoch
                    lock.unlock()
                    if stopped { throw URLError(.cancelled) }
                    Thread.sleep(forTimeInterval: min(0.05, max(0, until - ProcessInfo.processInfo.systemUptime)))
                } while ProcessInfo.processInfo.systemUptime < until
            }
        }
    }

    private func fetchOnce(at offset: Int64, count: Int, epoch: UInt64, revision: String?) throws -> ScopedMediaResponse {
        let request = ScopedMediaRequest(url: url, access: access, offset: offset, count: count, received: received,
                                         revision: revision)
        lock.lock()
        guard !closed && !interrupted && epoch == cancellationEpoch else { lock.unlock(); throw URLError(.cancelled) }
        operation = request
        lock.unlock()
        defer { lock.lock(); operation = nil; lock.unlock() }
        return try request.run(in: transport)
    }

    func read(_ buffer: UnsafeMutablePointer<UInt8>?, size: Int32) -> Int32 {
        guard let buffer, size > 0 else { return 0 }
        lock.lock()
        let stopped = closed || interrupted
        let epoch = cancellationEpoch
        if !stopped { hasRead = true }
        lock.unlock()
        guard !stopped else { return -1 }
        if let totalSize, position >= totalSize { return 0 }
        do {
            if position < cacheStart || position >= cacheStart + Int64(cache.count) {
                let remaining = totalSize.map { max(0, $0 - position) } ?? 1_048_576
                let result = try fetch(at: position, count: Int(min(1_048_576, remaining)), epoch: epoch)
                cache = result.data
                cacheStart = position
                totalSize = result.totalSize ?? totalSize
            }
            let offset = Int(position - cacheStart)
            let count = min(Int(size), cache.count - offset)
            guard count > 0 else { return 0 }
            cache.withUnsafeBytes { bytes in buffer.update(from: bytes.baseAddress!.assumingMemoryBound(to: UInt8.self).advanced(by: offset), count: count) }
            position += Int64(count)
            return Int32(count)
        } catch { return -1 }
    }

    func seek(offset: Int64, whence: Int32) -> Int64 {
        let mode = whence & ~131072
        lock.lock()
        // Aether retains custom readers across audio-track rebuilds. A positional
        // seek starts the next read epoch; cancellation alone never closes the grant.
        if !closed, mode == 0, offset >= 0 { interrupted = false }
        let stopped = closed || interrupted
        let epoch = cancellationEpoch
        if !stopped { hasRead = true }
        lock.unlock()
        guard !stopped else { return -1 }
        if totalSize == nil, mode == 65536 || mode == 2 {
            do { totalSize = try fetch(at: 0, count: 1, epoch: epoch).totalSize } catch { return -1 }
        }
        if mode == 65536 { return totalSize ?? -1 }
        let target: Int64
        switch mode {
        case 0: target = offset
        case 1:
            let sum = position.addingReportingOverflow(offset)
            guard !sum.overflow else { return -1 }
            target = sum.partialValue
        case 2:
            guard let totalSize else { return -1 }
            let sum = totalSize.addingReportingOverflow(offset)
            guard !sum.overflow else { return -1 }
            target = sum.partialValue
        default: return -1
        }
        guard target >= 0 else { return -1 }
        position = target
        return target
    }

    func cancel() {
        lock.lock()
        cancellationEpoch &+= 1
        // A cancellation racing the initial read must prevent it from starting.
        // Once used, only the in-flight operation is interrupted: Aether may
        // reuse this reader immediately, even before a positional seek.
        if !hasRead { interrupted = true }
        let request = operation
        lock.unlock()
        request?.cancel()
    }

    func close() {
        lock.lock(); closed = true; let request = operation; lock.unlock()
        request?.cancel()
    }

    func makeSiblingReader() -> ScopedMediaByteReader { ScopedMediaByteReader(url: url, access: access, received: received, live: live, transport: transport) }
}
