# 002 · 本地执行隔离升级到 L1（OS 原生沙箱）

> **暂缓方案**。下文的网页容器是优先策略，并非所有站点都支持，也不排除网页大脑请求本机工具；[现行边界](../development/harness-brain-backend.md)仍为应用层限制。

状态： deferred（2026-12-14 决议：先批准制 + 分级标注，不写 native）

## 现状

- 网页站点大脑：站点自带容器/在线执行产出文件，Harness 只下载产物（filelinks / 回复图片下载链路），不需要本地沙箱。
- 本地模型大脑：`shell.exec` / `fs.*` 为 **L0 + 白名单 + 批准闸门 + 工作区约定**，非 OS 强制隔离；python/node 跑起来仍可越界读写/联网。

## 目标

本地执行达到 L1（OS 原生沙箱：同内核，syscall/FS/网络过滤），减少误操作，对齐 Claude Code Bash / Codex 本机沙箱档。

## Windows 约束

- 无 seccomp/Landlock；表内“受限 token”主要降权，不围 FS/网络。
- 真围 FS/网络需 AppContainer / JobObject+ACL（native 或 PowerShell P/Invoke），或容器（L2）。
- 开发机为 Win11 家庭版：无 Windows Sandbox；L2 只能 Docker/WSL2，偏重、非零成本默认。

## 候选方案

1. 受限令牌 lite：runas/SAFER 或 CreateRestrictedToken 降权；便宜但不围 FS/网络，半步 L1。
2. 真 L1 native helper：AppContainer / JobObject+ACL；工作量大，家庭版兼容需实测。
3. 可选 L2 容器：仅用户已装 Docker/WSL2 时作为可选执行器，不内置。

## 触发条件

用户要求免批准自动跑、或出现越界误操作事故时，再立项选 1/2/3；当前维持批准制并在 UI/文档标注分级。
