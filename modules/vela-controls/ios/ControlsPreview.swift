import SDWebImage
import UIKit

@MainActor
final class ControlsPreview {
    struct Frame: Decodable {
        let request: Int
        let session: String
        let source: Int
        let uri: String
        let columns: Int
        let rows: Int
        let column: Int
        let row: Int
        let width: Int
        let height: Int
    }

    private static let decoder = DispatchQueue(label: "app.ether.vela.controls.preview", qos: .userInitiated)
    private let layer: CALayer
    private let redraw: () -> Void
    private var aspect: CGFloat = 1
    private var task: DispatchWorkItem?

    init(layer: CALayer, redraw: @escaping () -> Void) {
        self.layer = layer
        self.redraw = redraw
        layer.contentsGravity = .resize
    }

    func decode(_ payload: String, width: CGFloat, current: @escaping (Frame) -> Bool) {
        task?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let frame = try? JSONDecoder().decode(Frame.self, from: Data(payload.utf8)),
                  frame.width > 0, frame.height > 0, (1...64).contains(frame.columns), (1...64).contains(frame.rows),
                  frame.uri.hasPrefix("data:image/"), let separator = frame.uri.firstIndex(of: ","),
                  let data = Data(base64Encoded: String(frame.uri[frame.uri.index(after: separator)...])) else { return }
            let aspect = CGFloat(frame.height) / CGFloat(frame.width)
            let dimension = CGSize(width: min(4096, width * CGFloat(frame.columns)),
                                   height: min(4096, width * aspect * CGFloat(frame.rows)))
            let options: [SDImageCoderOption: Any] = [.decodeThumbnailPixelSize: NSValue(cgSize: dimension)]
            guard let image = SDImageCodersManager.shared.decodedImage(with: data, options: options)?.cgImage else { return }
            let x = CGFloat(frame.column) / CGFloat(frame.columns)
            let y = CGFloat(frame.row) / CGFloat(frame.rows)
            DispatchQueue.main.async { [weak self] in
                guard let self, current(frame) else { return }
                self.aspect = aspect
                self.layer.contents = image
                self.layer.contentsRect = CGRect(x: x, y: y, width: 1 / CGFloat(frame.columns), height: 1 / CGFloat(frame.rows))
                self.redraw()
            }
        }
        task = work
        Self.decoder.async(execute: work)
    }

    func clear() {
        task?.cancel()
        task = nil
        layer.contents = nil
    }

    func position(head: CGFloat, above bottom: CGFloat, width: CGFloat, available: CGFloat) {
        let height = width * aspect
        let x = min(max(0, head - width / 2), max(0, available - width))
        layer.frame = CGRect(x: x, y: bottom - height, width: width, height: height)
    }
}
