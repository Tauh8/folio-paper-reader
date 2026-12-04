# 部署与更新

## 配置与目录

从项目根目录执行 `python3.12 scripts/folio.py init`。默认数据根目录为 `~/.local/share/folio`。可以事先设置绝对路径 `FOLIO_HOME`，随后为所有 Folio 命令使用同一路径。`init` 会生成随机服务令牌并以 0600 创建 `reader.env`，重复执行会保留已有配置。[配置模板](../config/reader.env.example)

| reader.env 设置 | 用途 |
| --- | --- |
| READER_SERVICE_TOKEN | 网站访问本地文献服务的随机令牌。 |
| READER_SERVICE_URL | 文献服务回环地址，默认 http://127.0.0.1:17322。启动器会同步配置 SDK 的内部回调地址。 |
| FOLIO_PORT | 网站端口，默认 17321。 |
| DEEPSEEK_API_KEY | 内置翻译和阅读助手的服务端凭据。可留空以使用文献管理和批注。 |
| READER_ASSISTANT_MODEL | 问答模型，默认 deepseek-flash。自定义翻译源在网站中配置。 |
| READER_DESKTOP | 个人桌面设为 1 可打开系统阅读器及文件管理器。服务器使用 0，提供浏览器打开、下载与文件夹定位。 |
| READER_IMPORT_SOURCE | 旧桌面导入来源的绝对路径；桌面模式可从网站打开对应原件。批注写入网站库的副本。 |

`library` 存放 PDF 和导入的目录索引，`state` 存放首次批注前备份，`releases` 存放按 Git 提交隔离的代码、依赖和构建产物。升级请保留数据根目录及浏览器站点数据。停机备份时复制整个数据根目录和原浏览器配置；`reader.env` 包含私密凭据。

## Linux 与远程访问

使用带 glibc 的 Linux、Python 3.12、Node.js 22.13+（22.x）和 Git。官方 Harness 的 Linux wheel 支持 manylinux_2_28 的 x86_64 和 ARM64。安装命令与首页相同。已有进程占用端口时，可使用另一个 `FOLIO_HOME` 并在其配置中修改两个端口。

服务默认在 127.0.0.1 上运行。对外访问时，在网站端口前配置 HTTPS 和单用户身份验证。反向代理关闭响应缓冲（Nginx 使用 `proxy_buffering off`），并把读取超时设得足够长以支持流式回答。内部文献服务仅供同机网站及单次 Harness 会话调用。每轮使用 sdk-minimal，会话工具包含论文读取、搜索及按权限开放的批注。

## 从现有安装迁移

1. 停止对旧网站文献库的写入，备份旧库和原浏览器站点数据。
2. 把**旧网站库**的 `catalog.json`、`papers/`、`uploads/`、`layout-v1/`（若有）复制到新根目录的 `library/`。目录层级和论文 ID 随索引保留。把已有的服务 `state/` 内容复制到新根目录的 `state/`。
3. 保留原浏览器、协议、主机名与端口，即可继续使用保存在该来源下的阅读记录和手动清单。在 macOS 桌面模式可配置 Finder 入口。
4. 打开一篇已有批注的论文，检查文件夹、原文、批注和历史对话。已有 PDF 上的 Folio 批注可继续修改和删除。

## 更新和回退

安装新版本时，先在本地仓库取得目标提交或发布标签。以下 shell 示例会让你输入选定的版本：

~~~sh
git fetch --tags
printf '%s ' '要安装的标签或提交：'
read -r revision
python3.12 scripts/folio.py install "$revision"
python3.12 scripts/folio.py status
~~~

安装器从选定提交导出源码，在单独目录校验 Python 依赖哈希、执行 npm ci、静态检查、测试和生产构建，再用临时空文献库检查两个服务能否启动。成功后原子切换版本记录，**下一次启动**使用新版本。正在进行的阅读会话可先结束，再停止旧进程并重新运行 `start`。失败的安装会保留之前的版本选择。

~~~sh
python3.12 scripts/folio.py rollback
python3.12 scripts/folio.py start
~~~

回退会选回上一次通过检查的代码版本。两个版本共享同一份文献和配置。将来如有数据格式变化，发布说明应附迁移和数据恢复方法。
