import Foundation

/// Main-queue state shared by the stages of a poster with one encoded source.
final class CollectionPosterTransfers<Key: Hashable, Payload> {
    final class Lease {
        private let release: () -> Void

        init(release: @escaping () -> Void) { self.release = release }

        deinit { release() }
    }

    private final class Transfer {
        var leases: Set<UUID> = []
        var pending: [UUID: (Payload?) -> Void] = [:]
        var result: Result?
        var cancel: (() -> Void)?
    }

    private struct Result {
        let payload: Payload?
    }

    private var transfers: [Key: Transfer] = [:]
    private let dispose: (@escaping () -> Void) -> Void

    init(dispose: @escaping (@escaping () -> Void) -> Void) { self.dispose = dispose }

    func retain(_ key: Key) -> Lease? {
        guard let transfer = transfers[key] else { return nil }
        return subscribe(key, transfer: transfer) { _ in }
    }

    func acquire(_ key: Key, receive: @escaping (Payload?) -> Void,
                 start: (@escaping (Payload?) -> Void) -> (() -> Void)?) -> Lease {
        if let transfer = transfers[key] {
            if let result = transfer.result, result.payload == nil {
                transfers[key] = nil
            } else {
                return subscribe(key, transfer: transfer, receive: receive)
            }
        }
        let transfer = Transfer()
        transfers[key] = transfer
        let lease = subscribe(key, transfer: transfer, receive: receive)
        transfer.cancel = start { [weak self, weak transfer] payload in
            guard let self, let transfer, self.transfers[key] === transfer else { return }
            transfer.result = Result(payload: payload)
            transfer.cancel = nil
            let callbacks = Array(transfer.pending.values)
            transfer.pending.removeAll()
            callbacks.forEach { $0(payload) }
        }
        return lease
    }

    private func subscribe(_ key: Key, transfer: Transfer, receive: @escaping (Payload?) -> Void) -> Lease {
        let id = UUID()
        transfer.leases.insert(id)
        if let result = transfer.result { receive(result.payload) }
        else { transfer.pending[id] = receive }
        return Lease { [weak self, weak transfer] in
            self?.dispose { [weak self, weak transfer] in
                guard let self, let transfer, self.transfers[key] === transfer else { return }
                transfer.pending[id] = nil
                transfer.leases.remove(id)
                if transfer.leases.isEmpty {
                    self.transfers[key] = nil
                    transfer.cancel?()
                }
            }
        }
    }
}
