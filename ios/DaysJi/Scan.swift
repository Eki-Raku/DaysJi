import UIKit
import PhotosUI
import Vision
import AVFoundation
import ImageIO

final class ScanRequest {
    let id: String
    let imageOnly: Bool
    weak var picker: UIViewController?

    init(id: String, imageOnly: Bool = false) {
        self.id = id
        self.imageOnly = imageOnly
    }
}

extension BookController: UIImagePickerControllerDelegate, UINavigationControllerDelegate, PHPickerViewControllerDelegate {
    func scan(id: String, camera: Bool, imageOnly: Bool) async throws {
        guard scanRequest == nil, presentedViewController == nil,
              !imageOnly || canReturnPickedImage else { throw DeviceError.scan }
        let request = ScanRequest(id: id, imageOnly: imageOnly)
        scanRequest = request
        if camera {
            let available = UIImagePickerController.isSourceTypeAvailable(.camera)
            let allowed = available ? await AVCaptureDevice.requestAccess(for: .video) : false
            guard scanRequest === request else { return }
            guard allowed else {
                scanRequest = nil
                throw DeviceError.permission
            }
            let picker = UIImagePickerController()
            picker.sourceType = .camera
            picker.delegate = self
            request.picker = picker
            present(picker, animated: true)
        } else {
            var config = PHPickerConfiguration()
            config.filter = .images
            config.selectionLimit = 1
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            picker.modalPresentationStyle = .fullScreen
            request.picker = picker
            present(picker, animated: true)
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        guard scanRequest?.picker === picker else { return }
        cancelScan()
    }

    func cancelScan(replyToPage: Bool = true) {
        guard let request = scanRequest else { return }
        scanRequest = nil
        request.picker?.dismiss(animated: true)
        if replyToPage { reply(request.id) }
    }

    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        guard let request = scanRequest, request.picker === picker else { return }
        request.picker = nil
        picker.dismiss(animated: true)
        process(info[.originalImage] as? UIImage, request: request)
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        guard let request = scanRequest, request.picker === picker else { return }
        guard let item = results.first?.itemProvider else { cancelScan(); return }
        request.picker = nil
        picker.dismiss(animated: true)
        item.loadObject(ofClass: UIImage.self) { [weak self] result, _ in
            DispatchQueue.main.async { self?.process(result as? UIImage, request: request) }
        }
    }

    private func process(_ photo: UIImage?, request: ScanRequest) {
        guard scanRequest === request else { return }
        guard let photo else { scanRequest = nil; reply(request.id, error: .scan); return }
        process(request: request) { photo }
    }

    func scanImage(id: String, image: String) throws {
        guard scanRequest == nil, presentedViewController == nil else { throw DeviceError.scan }
        let request = ScanRequest(id: id)
        scanRequest = request
        process(request: request) {
            guard image.utf8.count <= 16 * 1024 * 1024, let comma = image.firstIndex(of: ","),
                  ["data:image/jpeg;base64", "data:image/png;base64", "data:image/webp;base64"]
                    .contains(String(image[..<comma])),
                  let bytes = Data(base64Encoded: String(image[image.index(after: comma)...])),
                  let source = CGImageSourceCreateWithData(bytes as CFData, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 1800
                  ] as CFDictionary) else { throw DeviceError.scan }
            return UIImage(cgImage: image)
        }
    }

    private func process(request: ScanRequest, photo: @escaping () throws -> UIImage) {
        let imageOnly = request.imageOnly
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let result = try? Self.recognize(photo(), imageOnly: imageOnly)
            DispatchQueue.main.async {
                guard let self, self.scanRequest === request else { return }
                if imageOnly && !self.canReturnPickedImage { self.cancelScan(); return }
                self.scanRequest = nil
                if let result { self.reply(request.id, value: result) }
                else { self.reply(request.id, error: .scan) }
            }
        }
    }

    nonisolated static func recognize(_ photo: UIImage, imageOnly: Bool) throws -> [String: Any] {
        let factor = min(1, 1800 / max(photo.size.width, photo.size.height))
        let size = CGSize(width: max(1, photo.size.width * factor), height: max(1, photo.size.height * factor))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let normalized = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            photo.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let jpeg = normalized.jpegData(compressionQuality: 0.8) else { throw DeviceError.scan }
        let image = "data:image/jpeg;base64," + jpeg.base64EncodedString()
        if imageOnly { return ["image": image, "lines": [String](), "boxes": [[String: CGFloat]]()] }

        guard let cg = normalized.cgImage else { throw DeviceError.scan }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
        request.usesLanguageCorrection = true
        try VNImageRequestHandler(cgImage: cg).perform([request])
        let recognized = (request.results ?? []).compactMap { observation -> (String, CGRect)? in
            guard let line = observation.topCandidates(1).first?.string else { return nil }
            return (line, observation.boundingBox)
        }
        let boxes = recognized.map { _, box in
            let x = min(1, max(0, box.minX))
            let y = min(1, max(0, 1 - box.maxY))
            return ["x": x, "y": y,
                    "width": min(1 - x, max(0, box.maxX - x)),
                    "height": min(1 - y, max(0, 1 - box.minY - y))]
        }
        return ["image": image, "lines": recognized.map { $0.0 }, "boxes": boxes]
    }
}
