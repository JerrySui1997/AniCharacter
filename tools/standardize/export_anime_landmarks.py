"""Convert the MIT-licensed hysts HRNetV2 landmark checkpoint to browser ONNX.

Requires anime-face-detector==0.1.0 and onnx==1.20.1. Pass the original
model.safetensors and the desired hrnetv2.onnx output path as arguments.
"""

from argparse import ArgumentParser

import onnx
import torch
from anime_face_detector._landmark import load_landmark_model


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint")
    parser.add_argument("output")
    args = parser.parse_args()
    torch.set_num_threads(4)
    model = load_landmark_model(args.checkpoint)
    network = torch.nn.Sequential(model.backbone, model.keypoint_head).eval()
    with torch.no_grad():
        # Batch contains the ordinary and horizontally flipped crop.
        torch.onnx.export(
            network, torch.zeros(2, 3, 256, 256), args.output,
            input_names=["crops"], output_names=["heatmaps"], opset_version=17,
            dynamo=False,
        )
    onnx.checker.check_model(args.output)


if __name__ == "__main__":
    main()
