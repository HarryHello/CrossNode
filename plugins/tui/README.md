# 终端工作台（TUI）

Crossnode 插件。用来在桌面版里查看终端工作台状态、管理 `crossnode` 命令入口，以及复制免安装启动命令。

## 安装与打开

- 桌面版：打开「设置 → 插件 → 已安装」，填写本目录或对应 Git 地址安装并启用。
- 启用后，顶栏会出现终端图标，左侧栏会新增「终端工作台」页面。

## 页面功能

- 查看当前命令入口路径、PATH 配置状态、运行时来源和 Host 入口。
- 一键把 `crossnode` 命令加入用户环境变量 PATH，或从 PATH 中移除本插件生成的入口。
- 复制 Windows 命令提示符、Windows PowerShell 和 macOS / Linux 终端可直接运行的启动命令。

## 免安装便携包用法

1. 解压 `Crossnode-TUI-Layered-windows-x64-portable.zip`，不需要安装到系统。
2. 双击 `Crossnode.exe` 打开桌面版。
3. 在命令提示符里运行 `crossnode-tui.cmd`，即可直接用包内的 `runtime` 和 `plugins\tui` 启动终端工作台。
4. 如果想在桌面版里看到插件页面：在「设置 → 插件 → 已安装」里安装包内的 `plugins\tui` 文件夹并启用。

## 注意

- 本插件不会改动本体设置，只在自己的数据目录保存定位信息和路径状态。
- 如果电脑上已经运行正式版 Crossnode，测试分层预览版前请先退出正式版，避免状态目录冲突。
- 需要 Crossnode `0.6.2` 及以上版本。
