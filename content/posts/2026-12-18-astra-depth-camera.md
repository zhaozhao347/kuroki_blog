---
title: 奥比中光Astra深度相机
date: 2026-12-18
category: 折腾
tags: [Astra, 深度相机, OpenNI, OpenCV, 人脸检测]
summary: 记录用 35 元淘来的奥比中光 Astra 深度相机：绕开 OpenCV 与新版 SDK，改用 OpenNI2 取帧，并接入 YuNet 人脸检测与卡尔曼跟踪。
cover: 8af36f8d8dc05126f6ddc4d57e41cd82-20261206172234-cm8uhsh.jpg
---

![8af36f8d8dc05126f6ddc4d57e41cd82](assets/8af36f8d8dc05126f6ddc4d57e41cd82-20261206172234-cm8uhsh.jpg)

## 一、35块钱买了个奥比中光的Astra双目相机耍起一下，准备学习一下双目测距

奥比中光的Astra是一款深度相机，这里科普下什么是深度相机：

普通相机拍摄出来之后，每一帧就是单纯的 2d 彩色图片，每个像素点记录Y颜色通道，仅此而已，但深度相机通过以下三种技术路线，使得摄像头可以返回物体距离（深度图），从而让相机这种传感器也能感知距离，于是计算机从深度相机里看到的世界变成了3d，我们也会叫深度相机叫3d相机

一般深度相机会有三种技术方案：

|路线|原理|代表|优点|短板|
| -----------------| -------------------------| ------------------------------------------| --------------------------------| ----------------------------------|
|结构光（Astra）|投射红外图案看形变|Astra、iPhone 前置 Face ID、刷脸支付设备|近距离精度高（毫米级）、成本低|量程近（约 0.6–8m）、怕室外强光|
|ToF 飞行时间|测红外光往返的时间/相位|Kinect v2、iPhone 后置 LiDAR|量程远、帧率高|精度略低、有多路径干扰|
|双目立体视觉|两个镜头模拟人眼看视差|ZED、部分车载双目|被动式、室外可用|依赖物体纹理、算力开销大|

## 二、cv2.VideoCapture 根本打不开

第一反应当然是 ​`cap = cv2.VideoCapture(1)`，先不管深度，能出画面就行。结果一直报错，起不来。

查了一圈才想明白：笔记本自带摄像头和普通 USB 摄像头走的是标准 UVC 协议，OpenCV 官方 wheel 默认只带这类后端；Astra 这种老深度相机走的是厂商自己的协议（深度流、彩色流都归驱动管），得靠 OpenNI 这种中间件把数据吐出来。

那是不是我的 OpenCV 太老？看了一眼：

```powershell
(venv) PS C:\Users\zhao\Desktop\opencv> python -m pip show opencv-python
Name: opencv-python
Version: 5.0.0.93
```

5.0 了，很新——所以不是版本太老的问题。OpenCV 官方 pip wheel 压根没编 OpenNI2 后端（要接这类相机得自己带着 OpenNI2 SDK 重编），而且 Astra 的彩色流也不走 UVC。这条路怎么调都打不开。

## 三、第 2 天：官方 SDK 也不认

接着去装奥比中光自己的 SDK。这里得先分清两代：新版 ​`pyorbbecsdk2`​ 只认新硬件，Astra 不在支持列表里；Astra 这一代对应的是老版 ​`pyorbbecsdk`​（社区版 ​`pyorbbecsdk-community`​），它本身就是架在 OpenNI 上的，文档只剩 github/gitcode 上的镜像：​`pyorbbecsdk/docs/README_CN.md`。

装上去调，一跑就 runtime error，这条路也走不通。那就不在 SDK 这层纠缠了，直接下到最底层的 OpenNI。

## 四、转 OpenNI

OpenNI（Open Natural Interaction）是一个开源的 3D 感知接口，作用是在硬件和软件之间做一层通用适配，所以它能绕开厂商 SDK 的版本问题。

本地搭法很简单，三步：

1. 下 OpenNI2 的 sdk，把 ​`Win64-Release\sdk\libs`​ 整个拷到 ​`opencv\libs`​（这层里要有 ​`OpenNI2.dll`​、​`OpenNI.ini`​，还有 ​`OpenNI2\Drivers` 目录，里面是老Astra的驱动）。
2. 建一个 Python 3.8 的虚拟环境 ​`venv`​（primesense 在 3.13 / 3.14 上一 import 就 ​`TypeError: abstract class`，实测 3.8、3.12 都稳）
3. `pip install primesense`​（​`primesense 2.2.0.30.post5`​，包名叫 primesense 和 openni 的两个 fork API 一样，本地装的是 primesense，所以代码里写 ​`from primesense import openni2`）。

然后第一段能跑的代码就是：

```python
import numpy as np
import primesense.openni2 as openni2

LIB_DIR = r"C:\Users\zhao\Desktop\opencv\libs"
openni2.initialize(LIB_DIR)
dev = openni2.Device(openni2.Device.enumerate_uris()[0])
print(dev.get_device_info().name)      # 打印出来 b'Astra'，这就是第一次成功
```

## 五、一些踩坑

### 坑 1：若不设 video_mode 直接读 frame 会阻塞

看着像“相机没数据”，其实是模式没定。正确顺序是先挑一个设备支持的模式赋给 ​`video_mode`​，再 ​`start()`：

```python
modes = list(depth.get_sensor_info().videoModes)
vm = next(m for m in modes
          if (m.resolutionX, m.resolutionY, m.fps, m.pixelFormat) == (640, 480, 30, 100))
depth.video_mode = vm      # 必须在 start() 之前
depth.start()
```

后来写代码时发现只调 ​`configure_mode(640,480,30,RGB888)`​ 在奥比这个扩展版驱动上有时不生效，帧就不是 RGB888，​`reshape(h,w,3)`​ 字节数对不上，表现成“读帧失败直接退出”，特别误导。所以最后写成先从 ​`videoModes`​ 里精确匹配一个赋上去，匹配不到再退回 ​`configure_mode`。

### 坑 2：帧开的堆要自己回收，不然收不到下一帧

OpenNI 底层（C++ 那层）里，color 和 depth 是两条独立的流，各自有自己的帧池，内存各自连续。​`read_frame()`​ 是从池子里抠一块空闲的出来，池子里一般两三块轮着。只要我拿着不 ​`close()`，下一帧就落不到我手上这块，它会去占别的空闲块；池子占满了驱动就丢帧或超时。也就是说这数据是我 release 之后才失效的，不是下一帧一来就没了。这点搞反了就会时不时读到脏数据，还特别难复现。

所以取帧的写法是：

```python
f = color.read_frame()
rgb = np.frombuffer(bytes(f.get_buffer_as_uint8()), np.uint8).reshape(f.height, f.width, 3)
bgr = rgb[:, :, ::-1].copy()
f.close()      # 还回帧池
```

## 六、最后

到这一步相机总算稳了。前面 ​`test.py`​ 里那套人脸检测代码基本能原样复用——它只吃一个 BGR 的 np 数组，把取帧那一行从 ​`cv2.VideoCapture(0)` 换成 OpenNI 读出来的数组就行。

顺手把深度图也显示出来。这里别每帧自己做归一化（亮度会跟着画面乱跳），固定映射 300–4000 mm：

```python
depth_view = np.clip((depth_img.astype(np.float32) - 300.0) * (255.0 / 3700.0), 0, 255).astype(np.uint8)
depth_view[depth_img == 0] = 0                      # 无效点留黑
depth_view = cv2.applyColorMap(depth_view, cv2.COLORMAP_JET)
```

检测器用 OpenCV 自带的 **YuNet**（​`face_detection_yunet_2023mar.onnx`​），先在 ​`test.py` 里拿笔记本摄像头调过，只做了个 EMA 平滑框。后来觉得 EMA 太憨（丢帧就没了、噪点直接跟着抖），换成卡尔曼：

- 状态 6 维 ​`[cx, cy, vx, vy, ln w, ln h]`，观测 4 维（中心 + 对数宽高，用对数是为了“缩放到尺寸”变成可加的变化）——宽高在对数空间里预测，不会出现负尺寸。
- 状态机：​`TENT → TRACK → COAST → LOST`​。起轨要连续命中 3 次（候选轨只累计不计 correct，不然一帧就把状态钉死）；确认后最多 coast 15 帧（这段用预测值画，还带速度衰减 0.9/帧）；低分框（<0.5）不许起轨；置信度越低 R 越大（​`k = 1 + 3(1-score)²`）。
- 自检：把每帧的 d²（NIS）存进一个 400 长度的 deque，画面上显示 ​`mean d2=x.xx (ideal 2.0)`。这个数字长期偏离 2 就说明 Q、R 没标好。

跑起来的日志很稳：

```text
b'Astra'
frame     1  检测到 1 张脸  状态 TENT  miss 0
frame    61  检测到 1 张脸  状态 TRACK  miss 0
frame   721  检测到 1 张脸  状态 TRACK  miss 0
```

![ed9f8798b5999abe0244b80e04bc9452](assets/ed9f8798b5999abe0244b80e04bc9452-20261218201910-a1i9r62.png)

还暂时没标定，可能深度上会有些问题，打算之后买标定板后继续更新！
