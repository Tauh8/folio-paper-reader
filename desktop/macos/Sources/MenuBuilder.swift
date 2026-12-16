import AppKit

final class MenuBuilder {
    static func buildMainMenu(target: AppDelegate) -> NSMenu {
        let mainMenu = NSMenu()

        // 1. Folio App Menu
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: AppConfig.appName)
        appMenu.addItem(withTitle: "关于 \(AppConfig.appName)", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        let check = NSMenuItem(title: "检查更新…", action: #selector(AppDelegate.menuCheckUpdates(_:)), keyEquivalent: "")
        check.target = target
        appMenu.addItem(check)
        appMenu.addItem(.separator())

        let settingsItem = NSMenuItem(title: "设置…", action: #selector(AppDelegate.menuOpenSettings(_:)), keyEquivalent: ",")
        settingsItem.target = target
        appMenu.addItem(settingsItem)

        let dataDirItem = NSMenuItem(title: "打开数据目录", action: #selector(AppDelegate.menuOpenDataDirectory(_:)), keyEquivalent: "d")
        dataDirItem.keyEquivalentModifierMask = [.command, .shift]
        dataDirItem.target = target
        appMenu.addItem(dataDirItem)

        let envItem = NSMenuItem(title: "编辑 reader.env…", action: #selector(AppDelegate.menuOpenConfigFile(_:)), keyEquivalent: "")
        envItem.target = target
        appMenu.addItem(envItem)

        let restartItem = NSMenuItem(title: "重启本机服务", action: #selector(AppDelegate.menuRestartRuntime(_:)), keyEquivalent: "")
        restartItem.target = target
        appMenu.addItem(restartItem)

        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 \(AppConfig.appName)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = NSMenuItem(title: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(hideOthers)
        appMenu.addItem(withTitle: "显示全部", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 \(AppConfig.appName)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        // 2. File Menu
        let fileMenuItem = NSMenuItem()
        let fileMenu = NSMenu(title: "文件")

        let newWindow = NSMenuItem(title: "新建窗口", action: #selector(AppDelegate.menuNewWindow(_:)), keyEquivalent: "n")
        newWindow.target = target
        fileMenu.addItem(newWindow)
        let importItem = NSMenuItem(title: "导入 PDF…", action: #selector(AppDelegate.menuImportPdf(_:)), keyEquivalent: "o")
        importItem.target = target
        fileMenu.addItem(importItem)

        fileMenu.addItem(.separator())

        let printItem = NSMenuItem(title: "打印…", action: #selector(AppDelegate.menuPrint(_:)), keyEquivalent: "p")
        printItem.target = target
        fileMenu.addItem(printItem)

        fileMenu.addItem(.separator())
        fileMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        fileMenuItem.submenu = fileMenu
        mainMenu.addItem(fileMenuItem)

        // 3. Edit Menu (essential so Cmd+C/V/X/A/Z work inside WKWebView)
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        let undoItem = NSMenuItem(title: "撤销", action: #selector(AppDelegate.menuMarkHistory(_:)), keyEquivalent: "z")
        undoItem.target = target
        editMenu.addItem(undoItem)
        let redoItem = NSMenuItem(title: "重做", action: #selector(AppDelegate.menuMarkHistory(_:)), keyEquivalent: "Z")
        redoItem.target = target
        redoItem.tag = 1
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redoItem)
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenu.addItem(.separator())

        let searchItem = NSMenuItem(title: "搜索文献", action: #selector(AppDelegate.menuFocusSearch(_:)), keyEquivalent: "k")
        searchItem.target = target
        editMenu.addItem(searchItem)
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        // 4. View Menu
        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "显示")

        let homeItem = NSMenuItem(title: "文献库首页", action: #selector(AppDelegate.menuGoHome(_:)), keyEquivalent: "1")
        homeItem.target = target
        viewMenu.addItem(homeItem)

        let reloadItem = NSMenuItem(title: "重新加载", action: #selector(AppDelegate.menuReload(_:)), keyEquivalent: "r")
        reloadItem.target = target
        viewMenu.addItem(reloadItem)

        viewMenu.addItem(.separator())

        let resetZoom = NSMenuItem(title: "界面实际大小", action: #selector(AppDelegate.menuResetZoom(_:)), keyEquivalent: "0")
        resetZoom.target = target
        viewMenu.addItem(resetZoom)

        let zoomIn = NSMenuItem(title: "放大界面", action: #selector(AppDelegate.menuZoomIn(_:)), keyEquivalent: "+")
        zoomIn.target = target
        viewMenu.addItem(zoomIn)

        let zoomOut = NSMenuItem(title: "缩小界面", action: #selector(AppDelegate.menuZoomOut(_:)), keyEquivalent: "-")
        zoomOut.target = target
        viewMenu.addItem(zoomOut)

        viewMenu.addItem(.separator())
        let fullItem = NSMenuItem(title: "进入/退出全屏", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullItem.keyEquivalentModifierMask = [.command, .control]
        viewMenu.addItem(fullItem)
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        // 5. Window Menu
        let windowMenuItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windowMenu.addItem(.separator())
        let tile = NSMenuItem(title: "左右并排", action: #selector(AppDelegate.menuTileWindows(_:)), keyEquivalent: "")
        tile.target = target
        windowMenu.addItem(tile)
        windowMenu.addItem(withTitle: "前置全部窗口", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: "")
        windowMenuItem.submenu = windowMenu
        mainMenu.addItem(windowMenuItem)
        NSApp.windowsMenu = windowMenu

        // 6. Help Menu
        let helpMenuItem = NSMenuItem()
        let helpMenu = NSMenu(title: "帮助")
        let logsItem = NSMenuItem(title: "显示本机服务日志", action: #selector(AppDelegate.menuOpenLogs(_:)), keyEquivalent: "")
        logsItem.target = target
        helpMenu.addItem(logsItem)
        helpMenuItem.submenu = helpMenu
        mainMenu.addItem(helpMenuItem)
        NSApp.helpMenu = helpMenu

        return mainMenu
    }
}
