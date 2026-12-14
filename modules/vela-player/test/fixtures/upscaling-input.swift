import CoreMedia
import Foundation

private func format(codec: CMVideoCodecType = kCMVideoCodecType_H264,
                    width: Int32 = 1280, height: Int32 = 720,
                    transfer: CFString? = kCMFormatDescriptionTransferFunction_ITU_R_709_2,
                    dolbyVision: Bool = false) -> CMFormatDescription {
    var extensions: [String: Any] = [:]
    if let transfer { extensions[kCMFormatDescriptionExtension_TransferFunction as String] = transfer }
    if dolbyVision {
        extensions[kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms as String] = ["dvvC": Data([1, 0, 0, 0])]
    }
    var description: CMFormatDescription?
    let result = CMVideoFormatDescriptionCreate(allocator: nil, codecType: codec, width: width,
                                                height: height, extensions: extensions as CFDictionary,
                                                formatDescriptionOut: &description)
    precondition(result == noErr)
    return description!
}

@main
enum Test {
    static func main() {
        precondition(UpscalingInput.scale([2, 1, 1.5, .nan, .infinity]) == 1.5)
        precondition(UpscalingInput.scale([1, 0.5]) == nil)
        precondition(!UpscalingInput.confirmedSDR([], width: 1280, height: 720))
        let sdr = format()
        precondition(UpscalingInput.confirmedSDR([sdr], width: 1280, height: 720))
        precondition(!UpscalingInput.confirmedSDR([sdr], width: 1920, height: 1080))
        let pq = format(codec: kCMVideoCodecType_HEVC, transfer: kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ)
        let hlg = format(codec: kCMVideoCodecType_HEVC, transfer: kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG)
        let dolby = format(codec: kCMVideoCodecType_HEVC, dolbyVision: true)
        for unsafe in [pq, hlg, dolby, format(transfer: nil)] {
            precondition(!UpscalingInput.confirmedSDR([sdr, unsafe], width: 1280, height: 720))
        }
    }
}
