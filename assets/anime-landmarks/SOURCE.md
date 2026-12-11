# Offline anime landmark model

- HRNetV2-W18 landmark checkpoint by hysts. https://huggingface.co/hysts/anime-face-detector-hrnetv2
- Original `model.safetensors` SHA-256 `e71271376406a743c01528a0460637fcc06e72aeeea583f85007cc72dc8b7a4a`.
- `hrnetv2.onnx` is a float32, opset 17 export of that checkpoint. `tools/standardize/export_anime_landmarks.py` rebuilds it from the original checkpoint.
- The offline pack also includes ONNX Runtime Web 1.23.2 and its CPU WebAssembly runtime. The accompanying `ONNXRuntime-ThirdPartyNotices.txt` comes from Microsoft's ONNX Runtime 1.23.2 wheel. https://github.com/microsoft/onnxruntime/tree/v1.23.2

## MIT License

Copyright (c) 2021 hysts  
Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
