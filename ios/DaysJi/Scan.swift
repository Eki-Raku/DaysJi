import UIKit
import PhotosUI
import Vision
import AVFoundation

extension BookController: UIImagePickerControllerDelegate, UINavigationControllerDelegate, PHPickerViewControllerDelegate {
    func scan(id: String, camera: Bool) async throws {
        guard scanID == nil, presentedViewController == nil else { throw DeviceError.scan }
        scanID = id
        if camera {
            guard UIImagePickerController.isSourceTypeAvailable(.camera),
                  await AVCaptureDevice.requestAccess(for: .video) else {
                scanID = nil
                throw DeviceError.permission
            }
            guard scanID == id else { return }
            let picker = UIImagePickerController()
            picker.sourceType = .camera
            picker.delegate = self
            present(picker, animated: true)
        } else {
            var config = PHPickerConfiguration()
            config.filter = .images
            config.selectionLimit = 1
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            picker.modalPresentationStyle = .fullScreen
            present(picker, animated: true)
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        cancelScan()
    }
    func cancelScan() {
        if let id = scanID { reply(id); scanID = nil }
    }
    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        if let id = scanID { process(info[.originalImage] as? UIImage, id: id) }
    }
    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let item = results.first?.itemProvider, let id = scanID else { cancelScan(); return }
        item.loadObject(ofClass: UIImage.self) { [weak self] result, _ in
            DispatchQueue.main.async { self?.process(result as? UIImage, id: id) }
        }
    }
    private func process(_ photo: UIImage?, id: String) {
        guard id == scanID else { return }
        guard let photo else { scanID = nil; reply(id, error: .scan); return }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let result = try? Self.recognize(photo)
            DispatchQueue.main.async {
                guard let self, self.scanID == id else { return }
                self.scanID = nil
                if let result { self.reply(id, value: result) }
                else { self.reply(id, error: .scan) }
            }
        }
    }

    nonisolated static func recognize(_ photo: UIImage) throws -> [String: Any] {
        let factor = min(1, 1800 / max(photo.size.width, photo.size.height))
        let size = CGSize(width: photo.size.width * factor, height: photo.size.height * factor)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let normalized = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            photo.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let cg = normalized.cgImage, let jpeg = normalized.jpegData(compressionQuality: 0.8)
        else { throw DeviceError.scan }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
        request.usesLanguageCorrection = true
        try VNImageRequestHandler(cgImage: cg).perform([request])
        let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
        return ["image": "data:image/jpeg;base64," + jpeg.base64EncodedString(), "lines": lines]
    }
}
