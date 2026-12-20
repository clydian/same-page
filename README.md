# 合谱导航帧序

改前 11fec28a，改后 e9e46917。两次都使用生产构建、本地预览 Worker、合成账号及两个云盘。没有真实用户资料。Playwright Chromium 视口 390×844、820×1080，禁用 Service Worker。标记 420 的场景给 JS 和 API 请求各增加 420 毫秒等待，0 为本地不加等待。手机与 iPad 均为视口模拟。

每张图上排改前、下排改后，按点击后发起截图的实测毫秒数标注。前两张分别在点击后等待 140 毫秒、再等 350 毫秒截图，最后一张等目标出现后拍摄。因此各帧不是严格同步采样。截图等待只在测试脚本中使用。

[手机文件](files-390.png) · [手机设置](settings-390.png) · [手机成员](members-390.png)

[iPad 文件](files-820.png) · [iPad 设置](settings-820.png) · [iPad 成员](members-820.png)

## 如何读记录

before.json 和 after.json 按视口宽度、附加延迟、动作列出变化帧。每帧记录相对点击或 reload 的毫秒数和用竖线分隔的内容，依次为一级标题、文件列表开头、设置目录标记、基本信息盘名、成员或共享层标记、第一条状态文案、首项设置链接 y、文件列表 y。以 requestAnimationFrame 读取 DOM，可能包含视觉隐藏内容，不是设备呈现时间。api 为动作窗口内观察到的请求路径末段，js 为同窗口内的 JS 请求数，含原有后台预载。未统计 reload 的 JS 数。单轮观察仅用来定位等待和布局切换。

从已登录云盘首页、齿轮可见后等待 900 毫秒开始。files 为首次点文件，mine 为我的，again 为从我的回文件，home 后由齿轮进 settings。手机点 info，再返回目录。两种宽度都点 members 并返回，再点 layers。手机还返回再访 info2。退出设置后 revisit 回文件，再 reload 同一地址，保留 IndexedDB。最后 home2 打开切换器，switch 选择第二个盘，等 1 秒再点文件 second。
