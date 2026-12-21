# 安全报告与数据保护

## 私下报告安全问题

发现可能造成文献泄露、越权写入、密钥暴露或更新异常的安全问题时，请勿在公开 Issue、PR 或提交记录中写入复现细节。

1. 打开[仓库安全页](https://github.com/Tauh8/folio-paper-reader/security)。若页面提供 **Report a vulnerability**，请通过该入口提交私密报告。
2. 若没有该入口，按 [GitHub 的协调披露指引](https://docs.github.com/en/code-security/concepts/vulnerability-reporting-and-management/coordinated-disclosure)，从[问题入口](https://github.com/Tauh8/folio-paper-reader/issues/new/choose)新建空白 Issue，只询问维护者可用的私密联系方式。收到渠道后再私下发送详情。
3. 私密报告请提供版本或提交号、操作系统、启动方式、影响范围及用虚构数据复现的最少步骤。请使用占位符替换密钥、私人地址、真实对话和论文内容。

如密钥已暴露，请先在服务商处撤销或轮换密钥，再更新本机配置。删除公开内容后仍需轮换泄露的凭据。

## 版本与更新

请标明实际受影响的版本。如条件允许，可在独立测试库中确认[最新稳定版](https://github.com/Tauh8/folio-paper-reader/releases/latest)是否受影响。历史版本的问题也可以报告。修复涉及的版本请以[发布说明](CHANGELOG.md)和[安全公告](https://github.com/Tauh8/folio-paper-reader/security/advisories)为准。

从本仓库的 Releases 下载应用并[核对安装包](SUPPORT.md#核对安装包)。macOS 自动更新使用签名清单和安装包校验。当前手动下载的应用尚未经 Apple 公证。发布密钥应保存在仓库之外，详见[签名更新](docs/deployment.md#macos-签名更新)。

## 本机数据与模型调用

- **本机服务**默认监听 `127.0.0.1:17321`。请勿将端口转发到公网或共享网络。同源检查和 `X-Reader-Action` 写请求头不能替代用户身份验证。同机进程也可能访问接口。
- **文献与密钥**默认存放在 `~/.local/share/folio/` 下。`state/model.json` 和 `reader.env` 可能含有明文密钥。PDF、批注、原件、工作区、全文索引、快照及整库备份也可能包含敏感内容。请限制目录和备份的访问权限。
- **使用模型**时，翻译、问答和路线图会根据任务向配置的服务发送选段、问题、历史、元数据或论文片段。AI 整理会发送整理要求、目录名和书目信息。仅在勾选时附带已有摘要节选。使用未公开论文前请确认共享权限和服务商的数据政策。详见[数据与隐私](README.md#数据与隐私)和[模型接入](backend/README.md#模型接入)。
- **允许批注**会让单篇问答工具写入当前文献。外部 [folio-paper-manager](skills/folio-paper-manager/SKILL.md) 通过单独的文献管理接口查询、导入、移动文献并修改元数据。只向可信工具开放本机访问，操作前核对目标文献和范围。

普通使用问题可查看[帮助与反馈](SUPPORT.md)。贡献者请在[独立测试库](CONTRIBUTING.md#在独立文献库里试用)中复现，并使用公开或虚构的测试材料。
