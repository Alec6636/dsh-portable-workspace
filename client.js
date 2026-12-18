/**
 * `dsh-portable-workspace` — Client half.
 *
 * One hand-written CommonJS factory registered into the browser module loader
 * (no bundler, no JSX, no TypeScript; the only runtime import is `react`).
 *
 * Surfaces:
 *  - `sidebar.panellist` — a "移动工作区" row in the sidebar's global-panel nav.
 *  - `main` (key `portable-workspace`) — the page that row opens: volumes on
 *    this machine, their workspaces, and the create / unlock / install /
 *    migrate / open actions.
 *
 * Both read and write through the authenticated, Connection-fenced
 * `/portable-workspace/*` routes, so the panel, the agent tool and the Host
 * half always agree on what a workspace is.
 *
 * @module dsh-portable-workspace/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-portable-workspace',
  factory(require) {
    'use strict'

    const React = require('react')
    const h = React.createElement

    /** Dictionary namespace owned by this plugin. */
    const NS = 'portable-workspace'
    /** Host route prefix owned by the Host half. */
    const ROUTE_PREFIX = '/portable-workspace'
    /** Main-panel id of this page; the sidebar row reuses it as its list id. */
    const PANEL_ID = 'portable-workspace'

    // #region dictionaries
    const zh = {
      'panel.title': '移动工作区',
      'panel.subtitle': '会话、插件与交付都存放在移动盘上，不占这台电脑。',
      'panel.scan': '重新扫描',
      'panel.scanning': '正在扫描磁盘…',
      'panel.empty': '没有发现移动工作区。请插入移动盘，或在下面初始化一个。',
      'panel.offlineTitle': '脱机的盘',
      'panel.noWorkspace': '这块盘上还没有工作区。',
      'panel.createTitle': '新建移动工作区',
      'panel.createInstance': '新建便携实例',
      'panel.name': '名称',
      'panel.namePlaceholder': '例如：甲方案',
      'panel.passwordLabel': '密码（留空则不设密码）',
      'panel.passwordPlaceholder': '可留空',
      'panel.passwordConfirmLabel': '确认密码',
      'panel.passwordConfirmPlaceholder': '再输入一次',
      'panel.passwordMismatch': '两次输入的密码不一致。',
      'panel.showPassword': '显示密码',
      'panel.hidePassword': '隐藏密码',
      'panel.notes': '备注',
      'panel.create': '创建',
      'panel.cancel': '取消',
      'panel.open': '打开',
      'panel.opening': '正在打开…',
      'panel.unlockTitle': '工作区密码',
      'panel.unlock': '解锁',
      'panel.wrongPassword': '密码不正确。',
      'panel.pluginsTitle': '缺少插件',
      'panel.pluginsBody': '这台电脑上还缺少这个工作区依赖的插件。',
      'panel.install': '一键安装缺失插件',
      'panel.installOptional': '连可选插件一起装',
      'panel.skip': '跳过，直接打开',
      'panel.installing': '正在安装…',
      'panel.healthBadge': '依赖需修复',
      'panel.profileHealthTitle': '工作区依赖需要修复',
      'panel.profileHealthBody': '检测到依赖目录不完整，已阻止启动；会话、工程和设置不受影响。',
      'panel.profileHealthErrors': '检测到的问题',
      'panel.profileHealthRepair': '一键修复依赖',
      'panel.profileHealthRepairing': '正在重建依赖…',
      'panel.profileHealthWarning': '修复会把插件依赖重新安装到移动盘，并先关闭这个工作区的便携实例；不会删除会话、工程或设置。',
      'panel.profileHealthUnrepairable': '当前问题无法自动修复，请先查看诊断信息。',
      'panel.profileHealthDone': '依赖已修复并通过完整性检查，正在重新打开…',
      'panel.profileHealthFailed': '修复未完成，已保留原有数据；请查看日志或重试。',
      'health.missing-node-modules': 'node_modules 目录缺失，但清单仍声明了依赖。',
      'health.broken-node-modules-link': 'node_modules 链接指向的目标不存在。',
      'health.invalid-node-modules': 'node_modules 不是目录或有效链接。',
      'health.unreadable-node-modules': '无法读取 node_modules。',
      'health.missing-dependency': '有依赖包没有安装到 node_modules。',
      'health.corrupt-dependency': '有依赖包的目录或 package.json 损坏。',
      'health.missing-bundle': '已启用的插件包没有安装。',
      'health.corrupt-bundle': '已启用的插件包文件不完整。',
      'health.bundle-manifest-missing': '已启用的包没有声明 dsh.bundle。',
      'health.interrupted-repair': '上一次依赖安装或修复中断，留下了半完成的目录。',
      'health.manifest-invalid': 'profile 的 package.json 格式损坏，无法自动修复。',
      'health.manifest-unreadable': '无法读取 profile 的 package.json，无法自动修复。',
      'health.manifest-bundles-invalid': '已启用插件清单格式损坏，无法自动修复。',
      'health.profile-dir-missing': '找不到工作区的 profile 目录。',
      'panel.running': '运行中',
      'panel.stopped': '未运行',
      'panel.offline': '脱机',
      'panel.locked': '有密码',
      'panel.unlocked': '无密码',
      'panel.migrate': '迁移',
      'panel.delete': '删除',
      'panel.deleteConfirm': '删除这个工作区？它的会话与日志会一起删除。',
      'panel.settings': '设置',
      'panel.projectDir': '工程目录',
      'panel.logs': '启动日志',
      'panel.starter': '生成启动脚本',
      'panel.free': '可用',
      'panel.dshVersion': 'DSH 版本',
      'panel.pluginVersion': '插件版本',
      'panel.unknownVersion': '未知',
      'panel.initRoot': '初始化这块盘',
      'panel.rootPath': '移动工作区根目录',
      'panel.rootPlaceholder': 'H:\\Portable-DSH',
      'panel.init': '初始化',
      'panel.ready': '已就绪',
      'panel.launchUrl': '便携实例地址',
      'panel.copy': '复制',
      'panel.copied': '已复制',
      'panel.openInstance': '在新窗口打开',
      'panel.retry': '重试',
      'panel.dismiss': '关闭',
      'panel.fixedPort': '固定端口',
      'panel.fixedPortPlaceholder': '例如 51234',
      'panel.fixedPortHint': '端口范围 1024–65535，留空则每次随机分配。',
      'panel.changePort': '更换端口',
      'panel.changingPort': '正在更换端口…',
      'panel.portBusy': '端口被占用，请更换端口。',
      'panel.portInvalid': '端口必须是 1024–65535 之间的整数。',
      'panel.portSaved': '已保存，下次打开继续用这个端口。',
      'panel.portSame': '与旧端口一致，未作变更。',
      'panel.portAuto': '当前为自动分配端口，重启后可能变化。',
      'panel.optional': '可选',
      'panel.required': '必需',
      'panel.noPlugins': '这个工作区没有声明插件依赖。',
      'panel.conflict': '兼容性冲突',
      'panel.conflictBody': '以下插件与本机 DeepSeek Harness 版本不兼容：',
      'panel.conflictAdvice': '处理方案',
      'panel.moveTo': '迁移到',
      'panel.migrateMove': '迁移后删除源工作区',
      'panel.migrateGo': '开始迁移',
      'panel.migrating': '正在迁移…',
      'panel.migratePasswordLabel': '工作区密码',
      'panel.migratePasswordPlaceholder': '这个工作区有密码，请输入后再迁移',
      'panel.migrateQueued': '已把 {count} 个插件写入清单；下次打开该工作区会提示「一键安装缺少的插件」（安装日志在 plugins.log）',
      'panel.volumeCount': '{count} 个工作区',
      'panel.machine': '这台电脑',
      'panel.refreshHint': '插拔移动盘后点「重新扫描」。',
      'panel.accountImport': '同步本机登录',
      'panel.accountReady': '已登录',
      'panel.accountMissing': '这块盘上的实例还没登录',
      'panel.accountNoLocal': '本机也没有登录信息',
      'panel.accountImported': '登录信息已同步',
      'panel.accountBody': '把这台电脑上的 DSH 登录信息复制到移动盘，之后在任何电脑上打开这个工作区都不用重新登录。只复制凭据文件，不改动本机数据。',
      'panel.working': '处理中…',
      'panel.logout': '登出',
      'panel.logoutDone': '已登出，下次打开需要重新验证密码。',
      'panel.unlockedBadge': '已解锁',
      'panel.changePassword': '修改密码',
      'panel.changePasswordTitle': '修改工作区密码',
      'panel.oldPassword': '当前密码',
      'panel.oldPasswordPlaceholder': '输入当前密码（无密码则留空）',
      'panel.newPassword': '新密码',
      'panel.newPasswordPlaceholder': '留空表示取消密码',
      'panel.confirmNewPassword': '确认新密码',
      'panel.confirmNewPasswordPlaceholder': '再输入一次新密码',
      'panel.passwordChanged': '密码已修改',
      'panel.addPlugin': '添加插件',
      'panel.addPluginTitle': '添加插件到这块盘',
      'panel.addPluginBody': '从 npm 官方源下载并安装到移动盘上的便携配置里（不复制本机插件），会自动把市场短名补全为完整包名、并挑选与本机 DSH 兼容的版本。安装后重启便携实例生效。',
      'panel.pluginSpec': '包名（完整 npm 包名，含 @作者/ 前缀）',
      'panel.pluginSpecPlaceholder': 'dsh-web-all 或 @linxin666/dsh-web-all@0.4.14',
      'panel.addPluginOptional': '作为可选插件（可跳过）',
      'panel.pluginAdded': '插件已添加：',
      'panel.deletePhrase': '请输入下面的文字确认删除',
      'panel.deletePhraseLabel': '确认文字',
      'panel.deletePhraseHint': '我已知晓删除该工作区，无法恢复！',
      'panel.deletePasswordLabel': '工作区密码',
      'panel.deletePasswordPlaceholder': '有密码则输入，无密码留空',
      'panel.deleteNow': '确认删除',
      'panel.accountLogout': '退出登录',
      'panel.accountLogoutBody': '删除移动盘上复制过来的登录凭据。下次打开如需使用账号，请重新点「同步本机登录」。',
      'panel.signedOut': '已退出登录',
      'panel.stopAll': '关闭全部便携实例',
      'panel.stopAllWorking': '正在关闭…',
      'panel.stopAllDone': '已关闭 {count} 个便携实例',
      'panel.stopAllCookiePruned': '已顺带清理过期失效 Cookie',
      'panel.runningInstances': '当前有 {count} 个便携实例在运行中：{names}',
      'panel.rename': '重命名',
      'panel.renameTitle': '修改工作区名称',
      'panel.renamed': '名称已修改',
      'panel.renameGo': '保存名称',
      'panel.sessionMigrate': '迁移会话',
      'panel.sessionMigrateTitle': '迁移会话',
      'panel.sessionMigrateBody': '勾选要迁移的会话，选择来源和目标；会话日志、工程文件与交付物会一并复制。',
      'panel.sessionFrom': '来源',
      'panel.sessionTo': '目标',
      'panel.thisWorkspace': '当前工作区',
      'panel.localWorkspace': '本机（非移动工作区）',
      'panel.sessionSelectAll': '全选',
      'panel.sessionNone': '没有可迁移的会话',
      'panel.sessionMove': '迁移后从来源删除（移动而非复制）',
      'panel.sessionMigrateGo': '开始迁移',
      'panel.sessionMigrated': '已迁移 {count} 个会话',
      'panel.sessionMigratedDetail': '已迁移 {count} 个会话：工程/交付文件 {files} 个、附件 {attachments} 个，正文中 {paths} 处旧路径已改写为新目录。',
      'panel.sessionMigrateRebase': '工程文件、交付物与附件会一起复制；会话正文里的旧绝对路径会改写为新目录，换电脑后仍能定位。',
      'panel.backup': '备份与恢复',
      'panel.backupTitle': '备份与恢复',
      'panel.backupNow': '立即备份',
      'panel.backupDone': '备份已创建',
      'panel.backupList': '已有备份',
      'panel.backupEmpty': '还没有备份',
      'panel.maxBackupCount': '最多保留份数',
      'panel.autoBackup': '每次打开工作区前自动备份',
      'panel.backupAttachments': '备份包含附件（图片/文件）',
      'panel.autoBackupAttachments': '自动备份也包含附件（每份会大几百 MB）',
      'panel.backupAttachHint': '附件存在共享库里，备份只加一份硬链接，不会重复占磁盘。',
      'panel.backupHasAttach': '含附件',
      'panel.saveSettings': '保存设置',
      'panel.settingsSaved': '设置已保存',
      'panel.restore': '恢复',
      'panel.restoreTo': '恢复到',
      'panel.restorePhrase': '请输入下面的文字确认恢复',
      'panel.restorePhraseLabel': '确认文字',
      'panel.restorePhraseHint': '我已知晓恢复操作将覆盖原有移动工作区，请谨慎操作！',
      'panel.restorePasswordLabel': '被覆盖工作区的密码',
      'panel.restorePasswordPlaceholder': '有密码则输入，无密码留空',
      'panel.restoreNow': '确认恢复',
      'panel.restoreDone': '恢复完成',
      'panel.restoreWarning': '恢复会覆盖目标工作区的全部内容，请谨慎操作。',
      'panel.backupKindManual': '手动',
      'panel.backupKindAuto': '自动',
      'panel.backupKindPre': '恢复前留底',
      'panel.workspacePassword': '工作区密码',
      'panel.workspacePasswordPlaceholder': '有密码则输入，无密码留空',
      'panel.hintLabel': '密码提示（可选）',
      'panel.hintPlaceholder': '写一句帮自己想起密码的提示，别直接写密码',
      'panel.forgotPassword': '忘记密码？',
      'panel.showHint': '密码提示',
      'panel.recoveryTitle': '保存恢复密钥',
      'panel.recoveryWarn': '这串恢复密钥只显示这一次，请立即抄写并妥善保存；以后无法再查看。忘记密码时用它重设密码。',
      'panel.recoveryCodeLabel': '恢复密钥',
      'panel.recoveryCodePlaceholder': '例如 K7Q2-M9XP-3RTB-WH5N',
      'panel.recoveryGotIt': '我已抄写保存',
      'panel.recoverTitle': '用恢复密钥重设密码',
      'panel.recoverBody': '输入创建或修改密码时给你的恢复密钥，无需旧密码即可设置新密码。成功后会生成一串新的恢复密钥。',
      'panel.recoverGo': '重设密码',
      'panel.recovered': '密码已重设',
      'panel.sessionVerifyTitle': '先验证工作区密码',
      'panel.sessionVerifyBody': '该工作区设有密码。为保护会话隐私，请先验证密码，再进入迁移会话页面。',
      'panel.sessionVerifyGo': '验证并进入',
      'panel.sessionNoTitle': '（无主题会话）',
      'panel.declaredPlugins': '依赖插件',
      'panel.declaredExpand': '展开',
      'panel.declaredCollapse': '收起',
      'panel.declaredRemove': '从清单移除',
      'panel.declaredRemoveTitle': '从清单移除插件',
      'panel.declaredRemoveBody': '移除后，这台电脑打开该工作区将不再提示安装此插件。此操作只修改依赖清单，不卸载已安装的插件。',
      'panel.declaredRemoveGo': '移除',
      'panel.declaredRemoved': '已从依赖清单移除',
      'panel.declaredRemoveMissing': '从清单移除并跳过',
      'error.network': '无法连接 DSH 主机，请确认页面与主机的连接正常后重试。',
      'error.http': '请求失败（HTTP {status}）。',
      'error.unknown': '发生未知错误，请重试。',
    }
    const en = {
      'panel.title': 'Portable Workspace',
      'panel.subtitle': 'Sessions, plugins and deliverables live on the drive, not on this computer.',
      'panel.scan': 'Rescan',
      'panel.scanning': 'Scanning drives…',
      'panel.empty': 'No portable root found. Insert the drive, or initialize one below.',
      'panel.offlineTitle': 'Offline volumes',
      'panel.noWorkspace': 'No workspace on this volume yet.',
      'panel.createTitle': 'New workspace',
      'panel.createInstance': 'New portable instance',
      'panel.name': 'Name',
      'panel.namePlaceholder': 'e.g. Client Alpha',
      'panel.passwordLabel': 'Password (leave empty for none)',
      'panel.passwordPlaceholder': 'Optional',
      'panel.passwordConfirmLabel': 'Confirm password',
      'panel.passwordConfirmPlaceholder': 'Type it again',
      'panel.passwordMismatch': 'The two passwords do not match.',
      'panel.showPassword': 'Show password',
      'panel.hidePassword': 'Hide password',
      'panel.notes': 'Notes',
      'panel.create': 'Create',
      'panel.cancel': 'Cancel',
      'panel.open': 'Open',
      'panel.opening': 'Opening…',
      'panel.unlockTitle': 'Workspace password',
      'panel.unlock': 'Unlock',
      'panel.wrongPassword': 'Wrong password.',
      'panel.pluginsTitle': 'Missing plugins',
      'panel.pluginsBody': 'This computer does not have every plugin this workspace depends on.',
      'panel.install': 'Install missing plugins',
      'panel.installOptional': 'Install optional ones too',
      'panel.skip': 'Skip, open anyway',
      'panel.installing': 'Installing…',
      'panel.healthBadge': 'Dependencies need repair',
      'panel.profileHealthTitle': 'Workspace dependencies need repair',
      'panel.profileHealthBody': 'The dependency directory is incomplete, so launching was stopped. Sessions, projects and settings are untouched.',
      'panel.profileHealthErrors': 'Detected problems',
      'panel.profileHealthRepair': 'Repair dependencies',
      'panel.profileHealthRepairing': 'Rebuilding dependencies…',
      'panel.profileHealthWarning': 'Repair reinstalls plugin dependencies on this drive and first stops this workspace\'s portable instance. Sessions, projects and settings are not deleted.',
      'panel.profileHealthUnrepairable': 'This problem cannot be repaired automatically. Review the diagnostics first.',
      'panel.profileHealthDone': 'Dependencies are repaired and verified. Reopening…',
      'panel.profileHealthFailed': 'Repair did not finish. Existing data was kept; check the log or retry.',
      'health.missing-node-modules': 'node_modules is missing while dependencies are still declared.',
      'health.broken-node-modules-link': 'The node_modules link points to a missing target.',
      'health.invalid-node-modules': 'node_modules is not a directory or valid link.',
      'health.unreadable-node-modules': 'node_modules cannot be read.',
      'health.missing-dependency': 'A declared dependency package is not installed in node_modules.',
      'health.corrupt-dependency': 'A dependency directory or its package.json is damaged.',
      'health.missing-bundle': 'An enabled plugin package is not installed.',
      'health.corrupt-bundle': 'An enabled plugin package is incomplete.',
      'health.bundle-manifest-missing': 'An enabled package does not declare dsh.bundle.',
      'health.interrupted-repair': 'A previous dependency install or repair was interrupted, leaving a half-written tree.',
      'health.manifest-invalid': 'The profile package.json is malformed and cannot be repaired automatically.',
      'health.manifest-unreadable': 'The profile package.json cannot be read and cannot be repaired automatically.',
      'health.manifest-bundles-invalid': 'The enabled-plugin list is malformed and cannot be repaired automatically.',
      'health.profile-dir-missing': 'The workspace profile directory was not found.',
      'panel.running': 'Running',
      'panel.stopped': 'Stopped',
      'panel.offline': 'Offline',
      'panel.locked': 'Password protected',
      'panel.unlocked': 'No password',
      'panel.migrate': 'Move',
      'panel.delete': 'Delete',
      'panel.deleteConfirm': 'Delete this workspace? Its sessions and logs are removed.',
      'panel.settings': 'Settings',
      'panel.projectDir': 'Project folder',
      'panel.logs': 'Launch log',
      'panel.starter': 'Write launcher script',
      'panel.free': 'free',
      'panel.dshVersion': 'DSH version',
      'panel.pluginVersion': 'Plugin version',
      'panel.unknownVersion': 'unknown',
      'panel.initRoot': 'Initialize this drive',
      'panel.rootPath': 'Portable root path',
      'panel.rootPlaceholder': 'H:\\Portable-DSH',
      'panel.init': 'Initialize',
      'panel.ready': 'Ready',
      'panel.launchUrl': 'Portable instance URL',
      'panel.copy': 'Copy',
      'panel.copied': 'Copied',
      'panel.openInstance': 'Open in a new window',
      'panel.retry': 'Retry',
      'panel.dismiss': 'Dismiss',
      'panel.fixedPort': 'Fixed port',
      'panel.fixedPortPlaceholder': 'e.g. 51234',
      'panel.fixedPortHint': 'Ports 1024-65535; leave it empty to auto-assign a random port each time.',
      'panel.changePort': 'Change port',
      'panel.changingPort': 'Changing port…',
      'panel.portBusy': 'This port is already in use. Pick another port.',
      'panel.portInvalid': 'The port must be an integer between 1024 and 65535.',
      'panel.portSaved': 'Saved — this port will be reused next time.',
      'panel.portSame': 'Same as the saved port — nothing changed.',
      'panel.portAuto': 'Port is auto-assigned and may change after a restart.',
      'panel.optional': 'optional',
      'panel.required': 'required',
      'panel.noPlugins': 'This workspace declares no plugin dependencies.',
      'panel.conflict': 'Compatibility conflict',
      'panel.conflictBody': 'These plugins are incompatible with the DeepSeek Harness version on this computer:',
      'panel.conflictAdvice': 'What to do',
      'panel.moveTo': 'Move to',
      'panel.migrateMove': 'Delete the source workspace after the move',
      'panel.migrateGo': 'Start moving',
      'panel.migrating': 'Moving…',
      'panel.migratePasswordLabel': 'Workspace password',
      'panel.migratePasswordPlaceholder': 'This workspace is protected — enter its password to move it',
      'panel.migrateQueued': '{count} plugins queued; the next open will prompt "Install missing plugins" (log: plugins.log)',
      'panel.volumeCount': '{count} workspaces',
      'panel.machine': 'This computer',
      'panel.refreshHint': 'Rescan after plugging or unplugging a drive.',
      'panel.accountImport': 'Copy my sign-in',
      'panel.accountReady': 'Signed in',
      'panel.accountMissing': 'The instance on this drive is not signed in',
      'panel.accountNoLocal': 'Nothing to copy from this machine',
      'panel.accountImported': 'Sign-in copied',
      'panel.accountBody': 'Copy this computer\'s DSH sign-in onto the removable drive, so the workspace needs no fresh login on any other computer. Only the credential files are copied; local data is untouched.',
      'panel.working': 'Working…',
      'panel.logout': 'Log out',
      'panel.logoutDone': 'Signed out. The password is required again on the next open.',
      'panel.unlockedBadge': 'Unlocked',
      'panel.changePassword': 'Change password',
      'panel.changePasswordTitle': 'Change workspace password',
      'panel.oldPassword': 'Current password',
      'panel.oldPasswordPlaceholder': 'Current password (leave empty if none)',
      'panel.newPassword': 'New password',
      'panel.newPasswordPlaceholder': 'Leave empty to remove the password',
      'panel.confirmNewPassword': 'Confirm new password',
      'panel.confirmNewPasswordPlaceholder': 'Type the new password again',
      'panel.passwordChanged': 'Password changed',
      'panel.addPlugin': 'Add plugin',
      'panel.addPluginTitle': 'Add a plugin to this drive',
      'panel.addPluginBody': 'Downloaded from the npm registry into the portable profile on the drive (not copied from this computer). Market short names and DSH-compatible versions are resolved automatically. Restart the portable instance for it to take effect.',
      'panel.pluginSpec': 'Package name (full npm name, with @scope/ prefix)',
      'panel.pluginSpecPlaceholder': 'dsh-web-all or @linxin666/dsh-web-all@0.4.14',
      'panel.addPluginOptional': 'Optional plugin (can be skipped)',
      'panel.pluginAdded': 'Plugin added:',
      'panel.deletePhrase': 'Type the phrase below to confirm deletion',
      'panel.deletePhraseLabel': 'Confirmation phrase',
      'panel.deletePhraseHint': 'I understand this workspace will be permanently deleted',
      'panel.deletePasswordLabel': 'Workspace password',
      'panel.deletePasswordPlaceholder': 'Enter it if set, otherwise leave empty',
      'panel.deleteNow': 'Delete now',
      'panel.accountLogout': 'Sign out',
      'panel.accountLogoutBody': 'Remove the copied sign-in credentials from the removable drive. Use "Copy my sign-in" again on the next open if you need the account.',
      'panel.signedOut': 'Signed out',
      'panel.stopAll': 'Stop all portable instances',
      'panel.stopAllWorking': 'Stopping…',
      'panel.stopAllDone': 'Stopped {count} portable instance(s)',
      'panel.stopAllCookiePruned': 'also cleared stale auth cookies',
      'panel.runningInstances': '{count} portable instance(s) currently running: {names}',
      'panel.rename': 'Rename',
      'panel.renameTitle': 'Rename workspace',
      'panel.renamed': 'Name updated',
      'panel.renameGo': 'Save name',
      'panel.sessionMigrate': 'Migrate sessions',
      'panel.sessionMigrateTitle': 'Migrate sessions',
      'panel.sessionMigrateBody': 'Select sessions, source and destination; logs, project files and deliverables are copied together.',
      'panel.sessionFrom': 'Source',
      'panel.sessionTo': 'Destination',
      'panel.thisWorkspace': 'This workspace',
      'panel.localWorkspace': 'This computer (local)',
      'panel.sessionSelectAll': 'Select all',
      'panel.sessionNone': 'No sessions to migrate',
      'panel.sessionMove': 'Delete from source after migrating (move, not copy)',
      'panel.sessionMigrateGo': 'Migrate selected',
      'panel.sessionMigrated': 'Migrated {count} session(s)',
      'panel.sessionMigratedDetail': 'Migrated {count} session(s): {files} project/deliverable files, {attachments} attachments, {paths} stale paths rewritten to the new folder.',
      'panel.sessionMigrateRebase': 'Project files, deliverables and attachments are copied along; stale absolute paths inside the session are rewritten to the new folder, so they still resolve on another computer.',
      'panel.backup': 'Backup & restore',
      'panel.backupTitle': 'Backup & restore',
      'panel.backupNow': 'Back up now',
      'panel.backupDone': 'Backup created',
      'panel.backupList': 'Existing backups',
      'panel.backupEmpty': 'No backups yet',
      'panel.maxBackupCount': 'Max backups to keep',
      'panel.autoBackup': 'Auto-backup before each open',
      'panel.backupAttachments': 'Include attachments (images/files)',
      'panel.autoBackupAttachments': 'Include them in auto-backups too (hundreds of MB each)',
      'panel.backupAttachHint': 'Attachments live in the shared store; a backup hard-links them, so it costs no extra disk.',
      'panel.backupHasAttach': 'with attachments',
      'panel.saveSettings': 'Save settings',
      'panel.settingsSaved': 'Settings saved',
      'panel.restore': 'Restore',
      'panel.restoreTo': 'Restore into',
      'panel.restorePhrase': 'Type the phrase below to confirm restore',
      'panel.restorePhraseLabel': 'Confirmation phrase',
      'panel.restorePhraseHint': 'I understand restoring will overwrite this workspace',
      'panel.restorePasswordLabel': 'Password of the overwritten workspace',
      'panel.restorePasswordPlaceholder': 'Enter it if set, otherwise leave empty',
      'panel.restoreNow': 'Restore now',
      'panel.restoreDone': 'Restore complete',
      'panel.restoreWarning': 'Restore overwrites all content of the target workspace. Proceed carefully.',
      'panel.backupKindManual': 'Manual',
      'panel.backupKindAuto': 'Auto',
      'panel.backupKindPre': 'Pre-restore',
      'panel.workspacePassword': 'Workspace password',
      'panel.workspacePasswordPlaceholder': 'Enter it if set, otherwise leave empty',
      'panel.hintLabel': 'Password hint (optional)',
      'panel.hintPlaceholder': 'A hint that jogs your memory, not the password itself',
      'panel.forgotPassword': 'Forgot password?',
      'panel.showHint': 'Password hint',
      'panel.recoveryTitle': 'Save your recovery key',
      'panel.recoveryWarn': 'This one-time recovery key is shown ONLY once. Write it down and keep it safe - you cannot view it again. Use it to reset a forgotten password.',
      'panel.recoveryCodeLabel': 'Recovery key',
      'panel.recoveryCodePlaceholder': 'e.g. K7Q2-M9XP-3RTB-WH5N',
      'panel.recoveryGotIt': 'I saved it',
      'panel.recoverTitle': 'Reset password with recovery key',
      'panel.recoverBody': 'Enter the recovery key you received when creating or changing the password. No old password needed. A fresh key is generated on success.',
      'panel.recoverGo': 'Reset password',
      'panel.recovered': 'Password reset',
      'panel.sessionVerifyTitle': 'Verify workspace password first',
      'panel.sessionVerifyBody': 'This workspace is password-protected. To protect session privacy, verify the password before entering the session migration page.',
      'panel.sessionVerifyGo': 'Verify & continue',
      'panel.sessionNoTitle': '(untitled session)',
      'panel.declaredPlugins': 'Declared plugins',
      'panel.declaredExpand': 'Expand',
      'panel.declaredCollapse': 'Collapse',
      'panel.declaredRemove': 'Remove from list',
      'panel.declaredRemoveTitle': 'Remove declared plugin',
      'panel.declaredRemoveBody': 'After removal, this computer will no longer prompt to install this plugin when opening the workspace. This only edits the declared list; it does not uninstall an installed plugin.',
      'panel.declaredRemoveGo': 'Remove',
      'panel.declaredRemoved': 'Removed from the declared list',
      'panel.declaredRemoveMissing': 'Remove from list & skip',
      'error.network': 'Cannot reach the DSH host. Check the page connection and try again.',
      'error.http': 'Request failed (HTTP {status}).',
      'error.unknown': 'Something went wrong. Please try again.',
    }
    // #endregion

    // #region theme tokens
    // Only host theme tokens: every surface follows light/dark switching
    // without a single literal colour.
    const T = {
      labelPrimary: 'var(--dsw-alias-label-primary)',
      labelSecondary: 'var(--dsw-alias-label-secondary)',
      labelTertiary: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))',
      bgBase: 'var(--dsw-alias-bg-base, Canvas)',
      bgLayer1: 'var(--dsw-alias-bg-layer-1, Canvas)',
      bgLayer2: 'var(--dsw-alias-bg-layer-2, Canvas)',
      border: 'var(--dsw-alias-border-l2)',
      borderL1: 'var(--dsw-alias-border-l1, var(--dsw-alias-border-l2))',
      brand: 'var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))',
      hoverFill: 'var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12))',
      error: 'var(--dsw-alias-state-error-primary)',
      success: 'var(--dsw-alias-state-success-primary)',
      warn: 'var(--dsw-alias-state-warn-primary, var(--dsw-alias-label-secondary))',
      business: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary))',
      focusRing:
        'var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))',
      radius: 'var(--dsw-radius-sm, 6px)',
      radiusLg: 'var(--dsw-radius-lg, 10px)',
      shadow: 'var(--dsw-shadow-md, 0 8px 24px rgba(0, 0, 0, 0.18))',
      font: 'var(--dsw-font-family, inherit)',
      mono: 'var(--dsw-font-family-mono, ui-monospace, SFMono-Regular, Consolas, monospace)',
    }
    // #endregion

    // #region icons
    /** Inline icon; artwork is our own and sized by the caller. */
    function Icon({ size = 16 }) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: size,
          height: size,
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'block' },
        },
        h('rect', {
          x: 2.2,
          y: 4.4,
          width: 11.6,
          height: 7.4,
          rx: 1.5,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
        }),
        h('circle', { cx: 5.4, cy: 8.1, r: 0.9, fill: 'currentColor' }),
        h('path', {
          d: 'M7.6 8.1h4.2',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M6 2.4h4',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          opacity: 0.6,
        }),
      )
    }
    // #endregion

    // #region shared helpers

    /** Absolute URL of one Host route on the page's own origin. */
    function hostUrl(path) {
      return new URL(`${ROUTE_PREFIX}${path}`, window.location.href).toString()
    }

    /**
     * Identity translator used when the slot hands us no `t`.
     *
     * It must be a module-level constant: an inline arrow would be a new
     * function on every render, and any `useCallback`/`useEffect` keyed on the
     * translator would then re-run forever.
     */
    function identityTranslate(key) {
      return key
    }

    /** A translator that never throws and is stable across renders. */
    function translatorOf(t) {
      if (typeof t === 'function') return t
      try {
        const bound = window.__DSH_LOCALE_BIND__
        if (typeof bound === 'function') return bound
      } catch {
        // ignore: the fallback below is always safe.
      }
      return identityTranslate
    }

    /** A short, localizable error description for a thrown request failure. */
    function errorMessageOf(error, t) {
      if (error !== null && typeof error === 'object' && typeof error.message === 'string' && error.message.trim() !== '') {
        return serverText(error.message.trim(), t)
      }
      if (error !== null && typeof error === 'object' && typeof error.httpStatus === 'number') {
        return t('error.http', { status: error.httpStatus })
      }
      if (error instanceof TypeError) return t('error.network')
      return t('error.unknown')
    }


    /** True when the DSH UI is in English (the bound namespace translator). */
    function isEnglishUI(t) {
      try { return t('panel.title') === 'Portable Workspace' } catch { return false }
    }

    /**
     * The Host emits Chinese for thrown errors, compatibility reasons, plugin
     * hints and offline reasons: it has no UI-locale context. Translate those
     * here, at the single client boundary, so every dialog / notice is fully
     * English when the DSH UI is English. Chinese UI keeps the originals.
     * Values are either exact strings or [RegExp, replacement] pairs; the
     * replacement may use $1..$n captures. Keep this list in sync with the
     * Chinese literals in index.js and lib/*.js (see the i18n coverage test).
     */
    const HOST_TEXT_EN = [
      // ---- password / destructive confirmations (failPassword) ----
      ['工作区密码不正确。', 'Incorrect workspace password.'],
      ['来源工作区密码不正确。', 'Incorrect source workspace password.'],
      ['目标工作区密码不正确。', 'Incorrect target workspace password.'],
      ['请输入确认文字后再删除。', 'Type the confirmation phrase before deleting.'],
      ['请输入确认文字后再恢复。', 'Type the confirmation phrase before restoring.'],
      ['两次输入的新密码不一致。', 'The two new passwords do not match.'],
      ['该工作区没有设置恢复密钥。', 'This workspace has no recovery key set.'],
      ['恢复密钥不正确。', 'Incorrect recovery key.'],
      ['找不到所选备份。', 'The selected backup was not found.'],
      ['来源和目标不能是同一个工作区。', 'Source and target cannot be the same workspace.'],
      ['请至少选择一个会话。', 'Select at least one session.'],
      ['缺少来源/目标盘或工作区 id。', 'Missing source/target drive or workspace id.'],
      // ---- launch / prepareOpen messages ----
      ['没有找到本机的 DeepSeek Harness 安装目录，无法启动便携实例。', 'The local DeepSeek Harness installation was not found, so the portable instance cannot start.'],
      ['没有找到本机的 DeepSeek Harness 安装目录。', 'The local DeepSeek Harness installation was not found.'],
      ['这个工作区已经在运行。', 'This workspace is already running.'],
      ['还缺少必需的插件，请先安装。', 'Required plugins are missing. Install them first.'],
      ['有插件与本机 DSH 版本不兼容，请查看处理方案。', 'Some plugins are incompatible with the local DSH version. See the suggestions.'],
      ['有可选插件未安装。', 'Some optional plugins are not installed.'],
      ['工作区依赖目录不完整，修复后才能打开。原始数据不会删除。', 'The workspace dependency directory is incomplete and must be repaired before opening. Your original data is preserved.'],
      ['工作区依赖目录异常，且无法自动修复；请查看诊断信息。', 'The workspace dependency directory is damaged and cannot be repaired automatically. Review the diagnostics.'],
      ['工作区依赖树检查通过，无需修复。', 'The workspace dependency tree passed inspection; no repair is needed.'],
      ['工作区依赖树已重建并通过完整性检查；会话和工程文件未改动，可以重新打开。', 'The workspace dependency tree was rebuilt and verified. Sessions and project files were not changed; you can reopen it.'],
      ['便携实例已启动，还在等待它就绪。', 'The portable instance has started; waiting for it to become ready.'],
      // ---- request parsing / dispatch ----
      ['请求体过大', 'Request body too large'],
      ['请求体必须是 JSON 对象', 'Request body must be a JSON object'],
      ['请求体不是合法 JSON', 'Request body is not valid JSON'],
      // ---- offline reasons ----
      ['移动盘未连接', 'Drive not connected'],
      ['无法访问', 'Inaccessible'],
      [/^离线：(.+)$/, 'Offline: $1'],
      // ---- manifest defaults / misc ----
      ['未命名工作区', 'Untitled workspace'],
      ['本机缺少 tar，无法解开压缩包备份。', 'tar is missing on this computer, so the zipped backup cannot be extracted.'],
      ['没有可用的便携 profile 目录。', 'No portable profile directory is available.'],
      ['这台电脑上没有找到随 DSH 一起安装的 pnpm，无法自动安装插件。', 'pnpm bundled with DSH was not found on this computer, so plugins cannot be installed automatically.'],
      // ---- lib/compatibility.js reasons + advice ----
      [/^插件要求 DSH (.+)，但无法读取本机 DSH 版本$/, 'The plugin requires DSH $1, but the local DSH version could not be read'],
      [/^本机 DSH (.+?) 不满足插件要求 (.+)$/, 'Local DSH $1 does not meet the plugin requirement $2'],
      [/^依赖 (.+?) 版本 (.+?) 不满足 (.+)$/, 'Dependency $1 version $2 does not satisfy $3'],
      ['建议升级本机 DeepSeek Harness 到该插件支持的版本，或在工作区设置里改用兼容版本；该插件为可选，也可以跳过不安装。', 'Upgrade the local DeepSeek Harness to a version the plugin supports, or switch to a compatible version in workspace settings; this plugin is optional and can be skipped.'],
      ['建议升级本机 DeepSeek Harness 到该插件支持的版本，或在工作区设置里改用兼容版本。', 'Upgrade the local DeepSeek Harness to a version the plugin supports, or switch to a compatible version in workspace settings.'],
      // The compatibility advice is a template: its tail may be an optional-plugin
      // clause or an interpolated value. Scrub the invariant prefix too so a
      // synthesized / future variant never leaks Chinese into the dialog.
      ['建议升级本机 DeepSeek Harness 到该插件支持的版本，或在工作区设置里改用兼容版本', 'Upgrade the local DeepSeek Harness to a version the plugin supports, or switch to a compatible version in workspace settings'],
      ['；该插件为可选，也可以跳过不安装', '; this plugin is optional and can be skipped'],
      // ---- lib/names.js hints / errors ----
      [/^已把市场短名 (.+?) 解析为完整包名 (.+?)。$/, 'Resolved the market short name $1 to the full package name $2.'],
      [/^最新版 (.+?) 要求 DSH (.+?)，本机 (.+?) 不满足，已改用兼容版 (.+?)。$/, 'Latest version $1 requires DSH $2, which the local $3 does not meet; using compatible version $4 instead.'],
      [/^最新版 (.+?) 要求 DSH (.+?)，本机 (.+?) 不满足，且没有找到兼容的旧版本。$/, 'Latest version $1 requires DSH $2, which the local $3 does not meet, and no compatible older version was found.'],
      [/^npm 上没有这个包名。.*$/, 'This package name does not exist on npm. The market shows short names; the real package name usually has an author prefix (for example dsh-web-all is @linxin666/dsh-web-all, modlens is @liustack/modlens). Enter the full package name.'],
      // ---- per-workspace home warnings (lib/home.js, index.js) ----
      ['这个盘不支持目录链接（NTFS 才支持），插件与附件会在每个工作区各存一份，占用明显更大。', 'This drive does not support directory links (NTFS is required), so plugins and attachments are copied into every workspace, using noticeably more space.'],
      [/^共享数据缺失：(.+?)。这些目录在卷上的实体已不存在，本次以空目录启动。$/, 'Shared data is missing: $1. Those directories no longer exist on the drive, so this session starts with empty ones.'],
      // The host joins the missing-directory list with the Chinese enumeration
      // comma; in an English UI it must read as a plain comma-separated list.
      ['、', ', '],
      ['共享数据缺失：', 'Shared data is missing: '],
      ['。这些目录在卷上的实体已不存在，本次以空目录启动。', '. Those directories no longer exist on the drive, so this session starts with empty ones.'],
      // ---- templated errors from index.js / lib/workspace.js ----
      [/^找不到工作区：(.+)$/, 'Workspace not found: $1'],
      [/^缺少字段：(.+)$/, 'Missing field: $1'],
      [/^没有这个接口：(.+)$/, 'Unknown endpoint: $1'],
      [/^本盘已有同名工作区：(.+)$/, 'A workspace with this name already exists on this drive: $1'],
      [/^目标盘已有同 id 的工作区：(.+)$/, 'A workspace with the same id already exists on the target drive: $1'],
      ['源盘和目标盘相同，无需迁移', 'Source and target drives are the same; nothing to migrate'],
      [/^找不到移动工作区根目录：(.+)$/, 'Portable workspace root not found: $1'],
    ]

    /** Exact-string rules, longest first, so a longer phrase is not mangled
     *  by a shorter one contained inside it. */
    const HOST_TEXT_EXACT = HOST_TEXT_EN.filter((r) => typeof r[0] === 'string')
      .slice().sort((a, b) => b[0].length - a[0].length)

    function translateEmbedded(value) {
      let out = value
      for (const [from, to] of HOST_TEXT_EXACT) {
        if (out.includes(from)) out = out.split(from).join(to)
      }
      return out
    }

    /** Translate one Host-emitted Chinese string when the UI is English.
     *  A templated Host string can contain another known Chinese phrase in
     *  its captured tail (e.g. "离线：移动盘未连接"), so after a regex hit we
     *  scrub any remaining exact phrases too, leaving no UI text in Chinese. */
    function serverText(text, t) {
      const str = String(text ?? '')
      if (str === '' || !isEnglishUI(t)) return str
      for (const rule of HOST_TEXT_EN) {
        if (typeof rule[0] === 'string') {
          if (str === rule[0]) return rule[1]
        } else if (rule[0].test(str)) {
          return translateEmbedded(str.replace(rule[0], rule[1]))
        }
      }
      return translateEmbedded(str)
    }

    /** A failure carrying either a Host payload or a transport status. */
    function requestFailure(payload, status) {
      const failure = new Error(
        payload !== null && typeof payload === 'object' && typeof payload.message === 'string'
          ? payload.message
          : `HTTP ${status}`,
      )
      failure.code = payload !== null && typeof payload === 'object' && typeof payload.code === 'string' ? payload.code : ''
      failure.httpStatus = status
      return failure
    }

    /**
     * POST one JSON body to a Host route and return its payload.
     * `timeoutMs` is optional: scanning/state calls pass it so a wedged Host
     * can never leave the panel stuck on "scanning" forever.
     */
    async function request(path, body, timeoutMs) {
      const controller = typeof timeoutMs === 'number' && typeof AbortController === 'function'
        ? new AbortController()
        : undefined
      const timer = controller === undefined ? undefined : window.setTimeout(() => controller.abort(), timeoutMs)
      let response
      try {
        response = await fetch(hostUrl(path), {
          method: body === undefined ? 'GET' : 'POST',
          headers: body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller?.signal,
        })
      } catch (error) {
        if (controller?.signal.aborted === true) {
          const failure = new Error('request timed out')
          failure.code = 'timeout'
          throw failure
        }
        throw error
      } finally {
        if (timer !== undefined) window.clearTimeout(timer)
      }
      const text = await response.text()
      let payload
      try {
        payload = text === '' ? {} : JSON.parse(text)
      } catch {
        payload = {}
      }
      if (!response.ok) throw requestFailure(payload, response.status)
      return payload
    }

    /** Format a byte count the way a disk shows free space. */
    function formatBytes(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      let size = value
      let index = 0
      while (size >= 1024 && index < units.length - 1) {
        size /= 1024
        index += 1
      }
      return `${size >= 100 || index === 0 ? Math.round(size) : size.toFixed(1)} ${units[index]}`
    }

    /** Focus/escape handling shared by the small modal below. */
    function useModal(onClose) {
      const ref = React.useRef(null)
      React.useEffect(() => {
        const previous = document.activeElement
        const timer = window.setTimeout(() => {
          const node = ref.current
          const target = node === null ? null : node.querySelector('[data-autofocus="true"]')
          if (target !== null && typeof target.focus === 'function') target.focus()
          else if (node !== null && typeof node.focus === 'function') node.focus()
        }, 0)
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onClose()
          }
        }
        window.addEventListener('keydown', onKey, true)
        return () => {
          window.clearTimeout(timer)
          window.removeEventListener('keydown', onKey, true)
          if (previous !== null && typeof previous.focus === 'function') previous.focus()
        }
      }, [onClose])
      return ref
    }

    /** A centred modal built from host-looking parts. */
    function Modal({ title, children, footer, onClose, width = 420 }) {
      const ref = useModal(onClose)
      return h(
        'div',
        {
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 2147483000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(0, 0, 0, 0.32)',
          },
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) onClose()
          },
        },
        h(
          'div',
          {
            ref,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': title,
            tabIndex: -1,
            style: {
              width: Math.max(280, Math.min(width, window.innerWidth - 32)),
              maxHeight: '80vh',
              overflow: 'auto',
              boxSizing: 'border-box',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              background: T.bgLayer1,
              border: `0.5px solid ${T.border}`,
              borderRadius: T.radiusLg,
              boxShadow: T.shadow,
              color: T.labelPrimary,
              font: `13px/20px ${T.font}`,
            },
          },
          h('div', { style: { fontSize: 15, fontWeight: 600 } }, title),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, children),
          footer === undefined ? null : h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } }, footer),
        ),
      )
    }

    /** One button in the host's own shape. */
    function Button({ children, onClick, kind = 'default', disabled = false, title, type = 'button' }) {
      const [hovered, setHovered] = React.useState(false)
      const [focused, setFocused] = React.useState(false)
      const primary = kind === 'primary'
      const danger = kind === 'danger'
      const background = disabled
        ? T.bgLayer2
        : primary
          ? T.brand
          : hovered
            ? T.hoverFill
            : 'transparent'
      const color = disabled
        ? T.labelTertiary
        : primary
          ? 'var(--dsw-alias-bg-base, #fff)'
          : danger
            ? T.error
            : T.labelPrimary
      return h(
        'button',
        {
          type,
          title,
          disabled,
          onClick,
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            height: 28,
            padding: '0 12px',
            border: primary ? 'none' : `0.5px solid ${T.border}`,
            borderRadius: T.radius,
            background,
            color,
            cursor: disabled ? 'not-allowed' : 'pointer',
            outline: focused ? T.focusRing : 'none',
            outlineOffset: 1,
            font: `13px/20px ${T.font}`,
            whiteSpace: 'nowrap',
          },
        },
        children,
      )
    }

    /** One text input in the host's own shape. */
    function TextField({ value, onChange, placeholder, type = 'text', autoFocus = false, onEnter }) {
      const [focused, setFocused] = React.useState(false)
      return h('input', {
        type,
        value,
        placeholder,
        'data-autofocus': autoFocus ? 'true' : undefined,
        onChange: (event) => onChange(event.target.value),
        onFocus: () => setFocused(true),
        onBlur: () => setFocused(false),
        onKeyDown: (event) => {
          if (event.key === 'Enter' && typeof onEnter === 'function') onEnter()
        },
        style: {
          height: 30,
          width: '100%',
          boxSizing: 'border-box',
          padding: '0 10px',
          border: `0.5px solid ${focused ? T.brand : T.border}`,
          borderRadius: T.radius,
          background: T.bgBase,
          color: T.labelPrimary,
          outline: 'none',
          font: `13px/20px ${T.font}`,
        },
      })
    }

    /** Small eye icon, drawn by us. `open=false` adds the "hidden" slash. */
    function EyeIcon({ open = true, size = 15 }) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: size,
          height: size,
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'block' },
        },
        h('path', {
          d: 'M1.2 8s2.4-4.1 6.8-4.1S14.8 8 14.8 8s-2.4 4.1-6.8 4.1S1.2 8 1.2 8z',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinejoin: 'round',
        }),
        h('circle', { cx: 8, cy: 8, r: 2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.2 }),
        open
          ? null
          : h('path', {
              d: 'M2.6 13.4 13.4 2.6',
              stroke: 'currentColor',
              strokeWidth: 1.4,
              strokeLinecap: 'round',
            }),
      )
    }

    /** Password input with a little eye button that reveals the value in plaintext. */
    function PasswordField({ t, value, onChange, placeholder, autoFocus = false, onEnter }) {
      const [visible, setVisible] = React.useState(false)
      const [focused, setFocused] = React.useState(false)
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            height: 30,
            width: '100%',
            boxSizing: 'border-box',
            border: `0.5px solid ${focused ? T.brand : T.border}`,
            borderRadius: T.radius,
            background: T.bgBase,
          },
        },
        h('input', {
          type: visible ? 'text' : 'password',
          value,
          placeholder,
          'data-autofocus': autoFocus ? 'true' : undefined,
          onChange: (event) => onChange(event.target.value),
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && typeof onEnter === 'function') onEnter()
          },
          style: {
            flex: 1,
            minWidth: 0,
            height: '100%',
            boxSizing: 'border-box',
            padding: '0 10px',
            border: 'none',
            background: 'transparent',
            color: T.labelPrimary,
            outline: 'none',
            font: `13px/20px ${T.font}`,
          },
        }),
        h(
          'button',
          {
            type: 'button',
            title: visible ? t('panel.hidePassword') : t('panel.showPassword'),
            'aria-label': visible ? t('panel.hidePassword') : t('panel.showPassword'),
            'aria-pressed': visible ? 'true' : 'false',
            onClick: () => setVisible(!visible),
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 30,
              height: '100%',
              flex: '0 0 30px',
              border: 'none',
              borderLeft: `0.5px solid ${T.border}`,
              background: 'transparent',
              color: T.labelSecondary,
              cursor: 'pointer',
              padding: 0,
            },
          },
          h(EyeIcon, { open: visible }),
        ),
      )
    }

    /** One labelled field. */
    function Field({ label, children }) {
      return h(
        'label',
        { style: { display: 'flex', flexDirection: 'column', gap: 4, color: T.labelSecondary, fontSize: 12 } },
        label,
        children,
      )
    }

    /** A small pill used for state (running, offline, locked…). */
    function Badge({ children, tone = 'neutral' }) {
      const color = tone === 'error' ? T.error : tone === 'success' ? T.success : tone === 'warn' ? T.warn : T.labelSecondary
      const background =
        tone === 'error'
          ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent)'
          : tone === 'success'
            ? 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)'
            : T.bgLayer2
      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            height: 18,
            padding: '0 7px',
            borderRadius: 999,
            background,
            color,
            font: `11px/18px ${T.font}`,
            whiteSpace: 'nowrap',
          },
        },
        children,
      )
    }
    // #endregion

    // #region panels

    /**
     * The page behind the sidebar row: volumes on this machine, their
     * workspaces, and the actions on one workspace.
     */
    function WorkspacePanel(props) {
      const t = translatorOf(props.t)
      // The slot may hand us a freshly bound translator on every render, so the
      // callbacks below read it through a ref instead of depending on it. Keying
      // an effect on the translator identity would refetch forever.
      const tRef = React.useRef(t)
      tRef.current = t
      // A duplicate mount (HMR / plugin reload) must never fan out two state
      // polls, and one pending poll must never be stacked on by a re-render.
      const loadInFlight = React.useRef(false)
      const mounted = React.useRef(true)
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [dialog, setDialog] = React.useState(null)
      // Migration progress for the workspace currently being opened: `null`
      // when nothing is being copied. The Host copies tens of thousands of
      // files on the first open of an upgraded workspace, so a static
      // "正在打开…" left the user unable to tell a slow migration from a hang.
      const [progress, setProgress] = React.useState(null)
      const [showCreate, setShowCreate] = React.useState(false)
      const [showInit, setShowInit] = React.useState(false)

      const load = React.useCallback(
        async (viaScan = false) => {
          if (loadInFlight.current === true) return
          loadInFlight.current = true
          setBusy(viaScan ? 'scan' : 'state')
          setError('')
          try {
            const payload = viaScan
              ? await request('/scan', {}, 30000)
              : await request('/state', undefined, 30000)
            if (mounted.current === true) setData(payload)
          } catch (failure) {
            if (mounted.current === true) setError(errorMessageOf(failure, tRef.current))
          } finally {
            loadInFlight.current = false
            if (mounted.current === true) setBusy('')
          }
        },
        [],
      )

      React.useEffect(() => {
        mounted.current = true
        void load(false)
        return () => {
          mounted.current = false
        }
      }, [load])

      /** Run one action with a busy label and a uniform failure surface. */
      /**
       * Poll the Host while an open is copying files.
       *
       * `/open` is one POST that answers only at the end, so progress has to be
       * read from a second route (`GET /progress`). The interval stops as soon
       * as the Host reports `active: false` or the open settles, so nothing
       * keeps polling in the background.
       */
      const watchProgress = React.useCallback((root, id) => {
        let stopped = false
        const tick = async () => {
          if (stopped) return
          try {
            const payload = await request(`/progress?root=${encodeURIComponent(root)}&id=${encodeURIComponent(id)}`, undefined, 8000)
            if (stopped) return
            if (payload !== null && typeof payload === 'object' && payload.active === true) {
              setProgress({ phase: payload.phase ?? '', done: payload.done ?? 0, total: payload.total ?? 0, elapsedMs: payload.elapsedMs ?? 0 })
            } else {
              setProgress(null)
              stopped = true
              return
            }
          } catch {
            // A failed poll is not a failed open: keep the last known number and
            // try again on the next tick.
          }
          if (!stopped) window.setTimeout(tick, 400)
        }
        void tick()
        return () => { stopped = true }
      }, [])

      const run = React.useCallback(
        async (label, action) => {
          setBusy(label)
          setError('')
          try {
            const result = await action()
            return result
          } catch (failure) {
            setError(errorMessageOf(failure, tRef.current))
            return undefined
          } finally {
            setBusy('')
          }
        },
        [],
      )

      /**
       * Open one workspace: unlock when needed, then report the launch.
       *
       * `skipMissingPlugins` is the explicit "open anyway" escape hatch from the
       * plugin dialog. Keep the password with the dialog state: after an install
       * the workspace is re-opened automatically, and replaying an empty
       * password would make the Host ask for it a second time.
       *
       * `portChange` is `{ port }` for the "更换端口" button: `port` is a number,
       * or `null` to go back to auto-assign. Omitted on a plain open, so the
       * Host keeps whatever port the workspace already saved.
       */
      const openWorkspace = React.useCallback(
        async (volume, workspace, password, skipMissingPlugins, portChange) => {
          const payload = {
            root: volume.root,
            id: workspace.id,
            password: password ?? '',
            skipMissingPlugins: skipMissingPlugins === true,
          }
          if (portChange !== undefined) payload.port = portChange.port
          // Start polling BEFORE the request: the copy begins inside it, and a
          // poll that starts after the first byte would miss the early phases.
          const stopWatching = watchProgress(payload.root, payload.id)
          let result
          try {
            result = await run('open', () => request('/open', payload))
          } finally {
            stopWatching()
            setProgress(null)
          }
          if (result === undefined) return
          if (result.ok !== true) {
            if (result.stage === 'password') {
              setDialog({ kind: 'password', volume, workspace, message: serverText(result.message ?? '', tRef.current), hint: workspace.passwordHint ?? '' })
              return
            }
            if (result.stage === 'plugins') {
              setDialog({
                kind: 'plugins',
                volume,
                workspace,
                password: password ?? '',
                missing: result.missing ?? [],
                optional: result.optionalMissing ?? [],
                conflicts: result.conflicts ?? [],
              })
              return
            }
            if (result.stage === 'profile-damaged') {
              setDialog({
                kind: 'profileHealth',
                volume,
                workspace,
                password: password ?? '',
                health: result.health,
                message: result.message ?? '',
              })
              return
            }
            if (result.stage === 'port-busy' || result.stage === 'port-invalid') {
              // The port box keeps its own error line: report the reason back to
              // it instead of painting the panel-level error strip behind the
              // dialog.
              if (portChange !== undefined) return result
              // A plain open whose SAVED port is taken: open the launch dialog
              // anyway with the saved number pre-filled and the reason under it,
              // so the fix is one edit away instead of hidden behind a strip.
              setDialog({
                kind: 'launched',
                volume,
                workspace,
                url: '',
                port: Number.isInteger(result.port) ? result.port : (workspace.port ?? null),
                portError: serverText(result.message ?? '', tRef.current) || tRef.current('panel.portBusy'),
                password: password ?? '',
              })
              return result
            }
            setError(serverText(result.message ?? '', tRef.current) || tRef.current('error.unknown'))
            return
          }
          if (result.stage === 'port-same') {
            // Nothing was restarted; keep the current address on screen.
            setDialog((previous) =>
              previous === null || previous.kind !== 'launched'
                ? previous
                : { ...previous, url: result.url !== undefined && result.url !== '' ? result.url : previous.url, portError: '' },
            )
            return result
          }
          if (result.stage === 'launched' || result.stage === 'running') {
            setDialog({ kind: 'launched', volume, workspace, url: result.url ?? '', port: result.port ?? null, password: password ?? '' })
            // A home warning (copy-mode cost, or shared payload that vanished)
            // must not be lost behind the launch dialog: it is the only place
            // the user learns attachments are gone.
            if (typeof result.homeWarn === 'string' && result.homeWarn !== '') setNotice(serverText(result.homeWarn, tRef.current))
            // What the upgrade actually moved, said once and only when it did
            // something: "已并入 12 个文件" is the sentence that tells a user
            // their old sessions came across instead of leaving them to guess.
            else if (typeof result.homeMigrated === 'string' && result.homeMigrated !== '') setNotice(result.homeMigrated)
          } else {
            setNotice(serverText(result.message ?? '', tRef.current))
            setDialog({ kind: 'launched', volume, workspace, url: result.url ?? '', port: result.port ?? null, pending: true, password: password ?? '' })
          }
          await load(false)
          return result
        },
        [run, load],
      )

      /**
       * Ask for a password before the first open, and after any re-plug.
       * A running instance only bypasses the dialog when this Host session
       * still holds the unlock (see /state -> unlocked).
       */
      const beginOpen = React.useCallback(
        (volume, workspace) => {
          if (workspace.running === true && workspace.unlocked === true) {
            setDialog({ kind: 'launched', volume, workspace, url: workspace.url ?? '', port: workspace.port ?? null, password: '' })
            return
          }
          if (workspace.passwordProtected === true) {
            setDialog({ kind: 'password', volume, workspace, message: '', hint: workspace.passwordHint ?? '' })
            return
          }
          void openWorkspace(volume, workspace, '')
        },
        [openWorkspace],
      )

      /** Delete a workspace after the typed-phrase + password dialog. */
      const deleteWorkspace = React.useCallback(
        async (volume, workspace, confirmPhrase, password) => {
          const result = await run('delete', () =>
            request('/delete', {
              root: volume.root,
              id: workspace.id,
              confirmPhrase,
              password: password ?? '',
            }),
          )
          if (result !== undefined) {
            setNotice(tRef.current('panel.delete'))
            await load(false)
          }
        },
        [run, load],
      )

      /** Log out: stop the instance, drop the unlock, refresh the list. */
      const logout = React.useCallback(
        async (volume, workspace) => {
          const result = await run('logout', () => request('/logout', { root: volume.root, id: workspace.id }))
          if (result !== undefined) {
            setNotice(tRef.current('panel.logoutDone'))
            await load(false)
          }
        },
        [run, load],
      )

      /** Change the workspace password (old / new / confirm). */
      const changePassword = React.useCallback(
        async (volume, workspace, oldPassword, newPassword, confirmPassword, hint) => {
          const result = await run('password/change', () =>
            request('/password/change', {
              root: volume.root,
              id: workspace.id,
              oldPassword,
              newPassword,
              confirmPassword,
              hint,
            }),
          )
          if (result !== undefined && result.ok === true) {
            await load(false)
          }
          return result
        },
        [run, load],
      )

      /** Add a plugin spec to the portable profile on this volume. */
      const addPlugin = React.useCallback(
        async (volume, workspace, spec, optional, password) => {
          const result = await run('plugins/add', () =>
            request('/plugins/add', {
              root: volume.root,
              id: workspace.id,
              spec,
              optional: optional === true,
              password,
            }, 300000),
          )
          if (result !== undefined && result.ok === true) {
            const detail = Array.isArray(result.hints) && result.hints.length > 0
              ? ` (${result.hints.map((x) => serverText(x, tRef.current)).join(' ')})`
              : ''
            setNotice(`${tRef.current('panel.pluginAdded')} ${result.name ?? spec}${detail}`)
            await load(false)
          } else if (result !== undefined && result.ok === false) {
            const tail = serverText(String(result.output ?? '').split('\n').filter(Boolean).slice(-3).join(' '), tRef.current)
            setError(tail || tRef.current('error.unknown'))
          }
          return result
        },
        [run, load],
      )

      /** Remove the copied account credentials from the portable home. */
      const accountLogout = React.useCallback(
        async (volume) => {
          const result = await run('account/logout', () => request('/account/logout', { root: volume.root }))
          if (result !== undefined) {
            setNotice(tRef.current('panel.signedOut'))
            await load(false)
          }
        },
        [run, load],
      )

      /** Stop every detached portable instance (the pre-upgrade escape hatch). */
      const stopAll = React.useCallback(
        async () => {
          const result = await run('stop-all', () => request('/stop-all', {}))
          if (result !== undefined) {
            let message = tRef.current('panel.stopAllDone', { count: result.killed ?? 0 })
            if (result.cookiePrune?.ok === true) {
              message += ' · ' + tRef.current('panel.stopAllCookiePruned')
            }
            setNotice(message)
            await load(false)
          }
        },
        [run, load],
      )

      const heading = h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('div', { style: { fontSize: 18, fontWeight: 600, color: T.labelPrimary } }, t('panel.title')),
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.subtitle')),
      )

      const toolbar = h(
        'div',
        { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
        h(Button, { onClick: () => void load(true), disabled: busy === 'scan' }, busy === 'scan' ? t('panel.scanning') : t('panel.scan')),
        h(Button, { onClick: () => setShowCreate(true), kind: 'primary' }, t('panel.createInstance')),
        h(Button, { onClick: () => setShowInit(true) }, t('panel.initRoot')),
        h(Button, { onClick: () => void stopAll(), disabled: busy !== '' }, busy === 'stop-all' ? t('panel.stopAllWorking') : t('panel.stopAll')),
        data === null
          ? null
          : h(
              'span',
              { style: { marginLeft: 'auto', fontSize: 11, color: T.labelTertiary } },
              // Which host build and which copy of THIS bundle are running.
              // Printing both is the fastest way to tell a stale in-memory
              // load (panel still on the previous version) from a regression.
              [
                data.dshVersion === '' || data.dshVersion === undefined
                  ? null
                  : `${t('panel.dshVersion')} ${data.dshVersion}`,
                data.pluginVersion === '' || data.pluginVersion === undefined
                  ? null
                  : `${t('panel.pluginVersion')} ${data.pluginVersion}`,
              ].filter((part) => part !== null).join('  ·  '),
            ),
      )

      const volumes = data === null ? [] : data.volumes ?? []
      const offline = data === null ? [] : data.offline ?? []

      const volumeCards = volumes.map((volume) =>
        h(
          'section',
          {
            key: volume.root,
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              padding: 14,
              border: `0.5px solid ${T.border}`,
              borderRadius: T.radiusLg,
              background: T.bgLayer1,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 13, fontWeight: 600, fontFamily: T.mono } }, volume.root),
            h(Badge, { tone: 'neutral' }, t('panel.volumeCount', { count: volume.workspaces.length })),
            volume.space === undefined
              ? null
              : h(
                  'span',
                  { style: { fontSize: 11, color: T.labelTertiary } },
                  `${t('panel.free')} ${formatBytes(volume.space.free)}`,
                ),
            h(
              'div',
              { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
              h(
                Button,
                {
                  onClick: () => {
                    setDialog({ kind: 'create', volume })
                  },
                },
                t('panel.createTitle'),
              ),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11 } },
            volume.account === undefined
              ? null
              : volume.account.portableSignedIn
                ? h(Badge, { tone: 'success' }, t('panel.accountReady'))
                : h(
                    'span',
                    { style: { color: T.labelTertiary } },
                    volume.account.localPresent ? t('panel.accountMissing') : t('panel.accountNoLocal'),
                  ),
            volume.account === undefined || volume.account.portableSignedIn || !volume.account.localPresent
              ? null
              : h(
                  Button,
                  {
                    onClick: () =>
                      setDialog({ kind: 'account', volume, message: '' }),
                  },
                  t('panel.accountImport'),
                ),
            volume.account !== undefined && volume.account.portableSignedIn === true
              ? h(Button, { onClick: () => setDialog({ kind: 'accountLogout', volume }) }, t('panel.accountLogout'))
              : null,
          ),
          volume.workspaces.length === 0
            ? h('div', { style: { fontSize: 12, color: T.labelTertiary } }, t('panel.noWorkspace'))            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                volume.workspaces.map((workspace) =>
                  h(
                    'div',
                    {
                      key: workspace.id,
                      style: {
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        padding: '10px 12px',
                        border: `0.5px solid ${T.borderL1}`,
                        borderRadius: T.radius,
                        background: T.bgBase,
                      },
                    },
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                      h('div', { style: { fontSize: 13, fontWeight: 600 } }, workspace.name),
                      workspace.running
                        ? h(Badge, { tone: 'success' }, t('panel.running'))
                        : h(Badge, { tone: 'neutral' }, t('panel.stopped')),
                      workspace.health?.ok === false
                        ? h(Badge, { tone: 'error' }, t('panel.healthBadge'))
                        : null,
                      workspace.passwordProtected
                        ? h(Badge, { tone: 'warn' }, t('panel.locked'))
                        : h(Badge, { tone: 'neutral' }, t('panel.unlocked')),
                      workspace.passwordProtected && workspace.unlocked === true
                        ? h(Badge, { tone: 'success' }, t('panel.unlockedBadge'))
                        : null,
                      workspace.reachable === false ? h(Badge, { tone: 'error' }, t('panel.offline')) : null,
                      h(
                        'div',
                        { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
                        h(
                          Button,
                          { kind: 'primary', onClick: () => beginOpen(volume, workspace), disabled: busy === 'open' },
                          busy === 'open' ? t('panel.opening') : t('panel.open'),
                        ),
                        workspace.passwordProtected && workspace.unlocked === true
                          ? h(Button, { onClick: () => void logout(volume, workspace), disabled: busy !== '' }, t('panel.logout'))
                          : null,
                        h(Button, { onClick: () => setDialog({ kind: 'changePassword', volume, workspace }) }, t('panel.changePassword')),
                        h(Button, { onClick: () => setDialog({ kind: 'addPlugin', volume, workspace }) }, t('panel.addPlugin')),
                        h(
                          Button,
                          {
                            onClick: () =>
                              setDialog({ kind: 'migrate', volume, workspace, toRoot: '', move: false }),
                          },
                          t('panel.migrate'),
                        ),
                        h(Button, { onClick: () => setDialog({ kind: 'rename', volume, workspace }) }, t('panel.rename')),
                        h(Button, { onClick: () => setDialog({ kind: 'sessions', volume, workspace }) }, t('panel.sessionMigrate')),
                        h(Button, { onClick: () => setDialog({ kind: 'backup', volume, workspace }) }, t('panel.backup')),
                        h(
                          Button,
                          {
                            kind: 'danger',
                            onClick: () => setDialog({ kind: 'delete', volume, workspace }),
                          },
                          t('panel.delete'),
                        ),
                      ),
                    ),
                    h(
                      'div',
                      { style: { fontSize: 11, color: T.labelTertiary, fontFamily: T.mono, wordBreak: 'break-all' } },
                      `${t('panel.projectDir')}: ${workspace.projectDir}`,
                    ),
                    h(DeclaredPlugins, {
                      key: 'declared',
                      t,
                      plugins: workspace.plugins,
                      onRemove: (entry) => setDialog({ kind: 'removeDeclared', volume, workspace, entry }),
                    }),
                  ),
                ),
              ),
        ),
      )

      const offlineCards =
        offline.length === 0
          ? null
          : h(
              'section',
              { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
              h('div', { style: { fontSize: 12, fontWeight: 600, color: T.labelSecondary } }, t('panel.offlineTitle')),
              offline.map((entry) =>
                h(
                  'div',
                  {
                    key: entry.root,
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '8px 12px',
                      border: `0.5px solid ${T.borderL1}`,
                      borderRadius: T.radius,
                      background: T.bgLayer1,
                      color: T.labelSecondary,
                    },
                  },
                  h(Badge, { tone: 'error' }, t('panel.offline')),
                  h('span', { style: { fontFamily: T.mono, fontSize: 12 } }, entry.root),
                  h('span', { style: { marginLeft: 'auto', fontSize: 11, color: T.labelTertiary } }, serverText(entry.reason, t)),
                ),
              ),
            )

      return h(
        'div',
        {
          style: {
            height: '100%',
            overflow: 'auto',
            boxSizing: 'border-box',
            padding: '20px 22px 32px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            background: T.bgBase,
            color: T.labelPrimary,
            font: `13px/20px ${T.font}`,
          },
        },
        heading,
        toolbar,
        data !== null && (data.runningInstances ?? []).length > 0
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  padding: '10px 12px',
                  border: `0.5px solid ${T.borderL1}`,
                  borderRadius: T.radius,
                  background: T.bgLayer2,
                  fontSize: 12,
                },
              },
              h(
                'div',
                { style: { color: T.labelSecondary } },
                t('panel.runningInstances', {
                  count: (data.runningInstances ?? []).length,
                  names: (data.runningInstances ?? []).join('、'),
                }),
              ),
            )
          : null,
        error === '' ? null : h('div', { style: { color: T.error, fontSize: 12 } }, error),
        notice === '' ? null : h('div', { style: { color: T.success, fontSize: 12 } }, notice),
        progress === null ? null : h(OpenProgress, { t, progress }),
        busy === 'state' && data === null
          ? h('div', { style: { fontSize: 12, color: T.labelTertiary } }, t('panel.scanning'))
          : volumes.length === 0
            ? h('div', { style: { fontSize: 12, color: T.labelSecondary, padding: '18px 0' } }, t('panel.empty'))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, volumeCards),
        offlineCards,
        h('div', { style: { fontSize: 11, color: T.labelTertiary, marginTop: 'auto' } }, t('panel.refreshHint')),

        showCreate
          ? h(CreateDialog, {
              t,
              fixedRoot: undefined,
              onClose: () => setShowCreate(false),
              onSubmit: async (values) => {
                const volumes0 = volumes
                const root = values.root !== '' ? values.root : volumes0[0]?.root ?? ''
                if (root === '') {
                  setError(t('panel.empty'))
                  return false
                }
                const result = await run('create', () =>
                  request('/create', {
                    root,
                    name: values.name,
                    password: values.password,
                    notes: values.notes,
                  }),
                )
                if (result === undefined) return false
                setShowCreate(false)
                setNotice(`${t('panel.createTitle')} ✓ ${result.name}`)
                await load(false)
                return true
              },
            })
          : null,

        showInit
          ? h(InitDialog, {
              t,
              onClose: () => setShowInit(false),
              onSubmit: async (root) => {
                const result = await run('init', () => request('/root/init', { root }))
                if (result === undefined) return false
                setShowInit(false)
                setNotice(`${root} ${t('panel.ready')}`)
                await load(false)
                return true
              },
            })
          : null,

        dialog === null
          ? null
          : dialog.kind === 'account'
            ? h(AccountDialog, {
                t,
                volume: dialog.volume,
                onClose: () => setDialog(null),
                onSubmit: async () => {
                  const current = dialog
                  const result = await run('account', () =>
                    request('/account/import', { root: current.volume.root, overwrite: true }),
                  )
                  if (result === undefined) return false
                  setDialog(null)
                  setNotice(`${t('panel.accountImported')} ✓ ${(result.copied ?? []).join(', ') || '—'}`)
                  await load(false)
                  return true
                },
              })
            : dialog.kind === 'accountLogout'
              ? h(ConfirmDialog, {
                  t,
                  title: t('panel.accountLogout'),
                  body: t('panel.accountLogoutBody'),
                  confirmLabel: t('panel.accountLogout'),
                  danger: true,
                  onClose: () => setDialog(null),
                  onConfirm: async () => {
                    const current = dialog
                    setDialog(null)
                    await accountLogout(current.volume)
                  },
                })
            : dialog.kind === 'changePassword'
              ? h(ChangePasswordDialog, {
                  t,
                  workspace: dialog.workspace,
                  busy: busy === 'password/change',
                  onClose: () => setDialog(null),
                  onSubmit: async (oldPassword, newPassword, confirmPassword, hint) => {
                    const current = dialog
                    const result = await changePassword(current.volume, current.workspace, oldPassword, newPassword, confirmPassword, hint)
                    if (result !== undefined && result.ok === true) {
                      if (result.recoveryCode) setDialog({ kind: 'recovery', code: result.recoveryCode, hint: result.passwordHint ?? '' })
                      else setDialog(null)
                    }
                  },
                })
            : dialog.kind === 'addPlugin'
              ? h(AddPluginDialog, {
                  t,
                  workspace: dialog.workspace,
                  busy: busy === 'plugins/add',
                  onClose: () => setDialog(null),
                  onSubmit: async (spec, optional, password) => {
                    const current = dialog
                    const result = await addPlugin(current.volume, current.workspace, spec, optional, password)
                    if (result !== undefined && result.ok === true) setDialog(null)
                  },
                })
            : dialog.kind === 'password'
            ? h(PasswordDialog, {
                t,
                workspace: dialog.workspace,
                message: dialog.message,
                hint: dialog.hint ?? dialog.workspace?.passwordHint ?? '',
                onClose: () => setDialog(null),
                onForgot: () => setDialog({ kind: 'forgot', volume: dialog.volume, workspace: dialog.workspace }),
                onSubmit: async (password) => {
                  const current = dialog
                  setDialog(null)
                  await openWorkspace(current.volume, current.workspace, password)
                },
              })
            : dialog.kind === 'removeDeclared'
              ? h(RemoveDeclaredDialog, {
                  t,
                  volume: dialog.volume,
                  workspace: dialog.workspace,
                  entry: dialog.entry,
                  onClose: () => setDialog(null),
                  onDone: async () => {
                    setDialog(null)
                    setNotice(t('panel.declaredRemoved'))
                    await load(false)
                  },
                })
            : dialog.kind === 'profileHealth'
              ? h(ProfileHealthDialog, {
                  t,
                  workspace: dialog.workspace,
                  root: dialog.volume.root,
                  health: dialog.health,
                  message: dialog.message,
                  initialPassword: dialog.password ?? '',
                  onClose: () => setDialog(null),
                  onRepaired: async () => {
                    const current = dialog
                    setDialog(null)
                    setNotice(t('panel.profileHealthDone'))
                    await load(false)
                    await openWorkspace(current.volume, current.workspace, current.password ?? '')
                  },
                })
            : dialog.kind === 'plugins'
              ? h(PluginsDialog, {
                  t,
                  workspace: dialog.workspace,
                  missing: dialog.missing ?? [],
                  optional: dialog.optional ?? [],
                  conflicts: dialog.conflicts ?? [],
                  busy: busy === 'install',
                  onClose: () => setDialog(null),
                  // "Open anyway" keeps the password and asks the Host to
                  // launch without the missing plugins.
                  onSkip: async () => {
                    const current = dialog
                    setDialog(null)
                    await openWorkspace(current.volume, current.workspace, current.password ?? '', true)
                  },
                  onRemoveMissing: async () => {
                    const current = dialog
                    const gapNames = new Set([...(current.missing ?? []), ...(current.optional ?? [])].map((x) => x.name))
                    const remaining = (current.workspace.plugins ?? []).filter((p) => !gapNames.has(p.name))
                    const result = await run('install', () =>
                      request('/update', {
                        root: current.volume.root,
                        id: current.workspace.id,
                        password: current.password ?? '',
                        plugins: remaining,
                      }),
                    )
                    if (result === undefined) return
                    if (result.ok !== true) {
                      setError(serverText(String(result.message ?? '').split('\n').slice(-3).join(' '), t))
                      return
                    }
                    setDialog(null)
                    setNotice(t('panel.declaredRemoved'))
                    await openWorkspace(current.volume, current.workspace, current.password ?? '', true)
                  },
                  onInstall: async (includeOptional) => {
                    const current = dialog
                    const result = await run('install', () =>
                      request('/install', {
                        root: current.volume.root,
                        id: current.workspace.id,
                        includeOptional,
                        password: current.password ?? '',
                      }),
                    )
                    if (result === undefined) return
                    if (result.ok === true) {
                      setDialog(null)
                      setNotice(`${t('panel.install')} ✓ ${(result.installed ?? []).join(', ') || '—'}`)
                      // Re-open with the password we already collected, so an
                      // encrypted workspace does not prompt a second time.
                      await openWorkspace(current.volume, current.workspace, current.password ?? '')
                      return
                    }
                    setError(serverText((result.output ?? '').split('\n').slice(-3).join(' '), t))
                  },
                })
              : dialog.kind === 'launched'
                ? h(LaunchedDialog, {
                    t,
                    workspace: dialog.workspace,
                    url: dialog.url,
                    port: dialog.port ?? null,
                    portError: dialog.portError ?? '',
                    pending: dialog.pending === true,
                    onClose: () => setDialog(null),
                    onRetry: async () => {
                      const current = dialog
                      setDialog(null)
                      await openWorkspace(current.volume, current.workspace, current.password ?? '')
                    },
                    onChangePort: async (nextPort) => {
                      const current = dialog
                      const result = await openWorkspace(current.volume, current.workspace, current.password ?? '', false, { port: nextPort })
                      // A changed port is a NEW instance: the dialog must point at
                      // the new address, otherwise the box says "saved" while the
                      // link above still opens the old port.
                      if (result !== undefined && result.ok === true) {
                        setDialog((previous) =>
                          previous === null || previous.kind !== 'launched'
                            ? previous
                            : {
                                ...previous,
                                url: result.url ?? '',
                                // An empty box means "auto" (user m18116): the
                                // host still reports the port it just picked, but
                                // writing that number back into the box would make
                                // the next open look like a pinned port.
                                port: Number.isInteger(nextPort) ? (Number.isInteger(result.port) ? result.port : nextPort) : null,
                                portError: '',
                                password: current.password ?? '',
                              },
                        )
                      }
                      return result
                    },
                  })
                : dialog.kind === 'delete'
                  ? h(DeleteDialog, {
                      t,
                      workspace: dialog.workspace,
                      busy: busy === 'delete',
                      onClose: () => setDialog(null),
                      onSubmit: async (confirmPhrase, password) => {
                        const current = dialog
                        await deleteWorkspace(current.volume, current.workspace, confirmPhrase, password)
                        setDialog(null)
                      },
                    })
                  : dialog.kind === 'migrate'
                    ? h(MigrateDialog, {
                        t,
                        volume: dialog.volume,
                        workspace: dialog.workspace,
                        volumes,
                        onClose: () => setDialog(null),
                        onSubmit: async (toRoot, move, password) => {
                          const current = dialog
                          const result = await run('migrate', () =>
                            request('/migrate', {
                              root: current.volume.root,
                              id: current.workspace.id,
                              toRoot,
                              move,
                              password,
                            }),
                          )
                          if (result === undefined) return false
                          setDialog(null)
                          const queued = Number(result.pluginsQueued ?? 0)
                          const queuedText = t('panel.migrateQueued', { count: queued }).replace('{count}', String(queued))
                          setNotice(
                            `${t('panel.migrate')} ✓ ${result.name} → ${result.toRoot}` +
                            (queued > 0 ? ` · ${queuedText}` : ''),
                          )
                          await load(false)
                          return true
                        },
                      })
                    : dialog.kind === 'rename'
                      ? h(RenameDialog, { t, volume: dialog.volume, workspace: dialog.workspace, onClose: () => setDialog(null), onDone: async (msg) => { setDialog(null); setNotice(msg); await load(false) } })
                    : dialog.kind === 'sessions'
                      ? h(SessionMigrateDialog, { t, volume: dialog.volume, workspace: dialog.workspace, volumes, onClose: () => setDialog(null), onDone: async (msg) => { setDialog(null); setNotice(msg); await load(false) } })
                    : dialog.kind === 'backup'
                      ? h(BackupDialog, { t, volume: dialog.volume, workspace: dialog.workspace, volumes, onClose: () => setDialog(null), onDone: async (msg) => { setDialog(null); setNotice(msg); await load(false) } })
                    : dialog.kind === 'recovery'
                      ? h(RecoveryDialog, { t, code: dialog.code, hint: dialog.hint, onClose: () => setDialog(null) })
                    : dialog.kind === 'forgot'
                      ? h(ForgotPasswordDialog, { t, volume: dialog.volume, workspace: dialog.workspace, onClose: () => setDialog(null), onDone: async (r) => {
                          if (r && r.recoveryCode) setDialog({ kind: 'recovery', code: r.recoveryCode, hint: r.passwordHint ?? '' })
                          else { setDialog(null); setNotice(t('panel.recovered')) }
                          await load(false)
                        } })
                    : dialog.kind === 'create'
                      ? h(CreateDialog, {
                          t,
                          fixedRoot: dialog.volume?.root,
                          onClose: () => setDialog(null),
                          onSubmit: async (values) => {
                            if (dialog.volume === undefined) return false
                            const result = await run('create', () =>
                              request('/create', {
                                root: dialog.volume.root,
                                name: values.name,
                                password: values.password,
                                notes: values.notes,
                                hint: values.hint,
                              }),
                            )
                            if (result === undefined) return false
                            if (result.recoveryCode) setDialog({ kind: 'recovery', code: result.recoveryCode, hint: result.passwordHint ?? '' })
                            else setDialog(null)
                            setNotice(`${t('panel.createTitle')} ✓ ${result.name}`)
                            await load(false)
                            return true
                          },
                        })
                      : null,
      )
    }

    /** Create form, used both inline and per volume. */
    function CreateDialog({ t, fixedRoot, onClose, onSubmit }) {
      const [root, setRoot] = React.useState(fixedRoot ?? '')
      const [name, setName] = React.useState('')
      const [password, setPassword] = React.useState('')
      const [confirm, setConfirm] = React.useState('')
      const [notes, setNotes] = React.useState('')
      const [hint, setHint] = React.useState('')
      const [submitting, setSubmitting] = React.useState(false)
      const [mismatch, setMismatch] = React.useState(false)
      const submit = async () => {
        if (submitting) return
        if (password !== confirm) {
          setMismatch(true)
          return
        }
        setMismatch(false)
        setSubmitting(true)
        try {
          await onSubmit({ root: root.trim(), name: name.trim(), password, notes: notes.trim(), hint: hint.trim() })
        } finally {
          setSubmitting(false)
        }
      }
      return h(
        Modal,
        {
          title: t('panel.createTitle'),
          onClose,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, { key: 'ok', kind: 'primary', onClick: () => void submit(), disabled: submitting }, t('panel.create')),
          ],
        },
        fixedRoot === undefined
          ? h(Field, { label: t('panel.rootPath') }, h(TextField, {
              value: root,
              onChange: setRoot,
              placeholder: t('panel.rootPlaceholder'),
            }))
          : h('div', { style: { fontFamily: T.mono, fontSize: 12, color: T.labelSecondary } }, fixedRoot),
        h(Field, { label: t('panel.name') }, h(TextField, {
          value: name,
          onChange: setName,
          placeholder: t('panel.namePlaceholder'),
          autoFocus: true,
          onEnter: () => void submit(),
        })),
        h(Field, { label: t('panel.passwordLabel') }, h(PasswordField, {
          t,
          value: password,
          onChange: (value) => { setPassword(value); setMismatch(false) },
          placeholder: t('panel.passwordPlaceholder'),
          onEnter: () => void submit(),
        })),
        h(Field, { label: t('panel.passwordConfirmLabel') }, h(PasswordField, {
          t,
          value: confirm,
          onChange: (value) => { setConfirm(value); setMismatch(false) },
          placeholder: t('panel.passwordConfirmPlaceholder'),
          onEnter: () => void submit(),
        })),
        mismatch
          ? h('div', { style: { color: T.error, fontSize: 12 } }, t('panel.passwordMismatch'))
          : null,
        h(Field, { label: t('panel.hintLabel') }, h(TextField, { value: hint, onChange: setHint, placeholder: t('panel.hintPlaceholder') })),
        h(Field, { label: t('panel.notes') }, h(TextField, { value: notes, onChange: setNotes })),
      )
    }

    /** Initialize a portable root on a drive the user names. */
    function InitDialog({ t, onClose, onSubmit }) {
      const [root, setRoot] = React.useState('')
      const [submitting, setSubmitting] = React.useState(false)
      const submit = async () => {
        if (submitting || root.trim() === '') return
        setSubmitting(true)
        try {
          await onSubmit(root.trim())
        } finally {
          setSubmitting(false)
        }
      }
      return h(
        Modal,
        {
          title: t('panel.initRoot'),
          onClose,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, {
              key: 'ok',
              kind: 'primary',
              onClick: () => void submit(),
              disabled: submitting || root.trim() === '',
            }, t('panel.init')),
          ],
        },
        h(Field, { label: t('panel.rootPath') }, h(TextField, {
          value: root,
          onChange: setRoot,
          placeholder: t('panel.rootPlaceholder'),
          autoFocus: true,
          onEnter: () => void submit(),
        })),
      )
    }

    /** Password prompt of one locked workspace. */
    function PasswordDialog({ t, workspace, message, hint, onForgot, onClose, onSubmit }) {
      const [password, setPassword] = React.useState('')
      const [submitting, setSubmitting] = React.useState(false)
      const [failed, setFailed] = React.useState(message !== undefined && message !== '')
      const submit = async () => {
        if (submitting) return
        setSubmitting(true)
        try {
          await onSubmit(password)
        } finally {
          setSubmitting(false)
          setFailed(true)
        }
      }
      return h(
        Modal,
        {
          title: `${t('panel.unlockTitle')} · ${workspace.name}`,
          onClose,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            ...(onForgot ? [h(Button, { key: 'forgot', onClick: onForgot }, t('panel.forgotPassword'))] : []),
            h(Button, { key: 'ok', kind: 'primary', onClick: () => void submit(), disabled: submitting }, t('panel.unlock')),
          ],
        },
        h(Field, { label: t('panel.passwordLabel') }, h(PasswordField, {
          t,
          value: password,
          onChange: (value) => { setPassword(value); setFailed(false) },
          autoFocus: true,
          onEnter: () => void submit(),
        })),
        hint && hint !== ''
          ? h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.showHint') + '：' + hint)
          : null,
        failed ? h('div', { style: { color: T.error, fontSize: 12 } }, t('panel.wrongPassword')) : null,
      )
    }

    /** Missing-plugin report with the one-click install. */
    function PluginsDialog({ t, workspace, missing, optional, conflicts, busy, onClose, onInstall, onSkip, onRemoveMissing }) {
      const conflictList = Array.isArray(conflicts) ? conflicts : []
      const hasGaps = missing.length > 0 || optional.length > 0
      return h(
        Modal,
        {
          title: `${t('panel.pluginsTitle')} · ${workspace.name}`,
          onClose,
          width: 460,
          footer: [
            hasGaps && typeof onRemoveMissing === 'function'
              ? h(Button, { key: 'removeMissing', onClick: () => void onRemoveMissing(), disabled: busy }, t('panel.declaredRemoveMissing'))
              : null,
            h(Button, { key: 'skip', onClick: () => void onSkip(), disabled: busy }, busy ? t('panel.installing') : t('panel.skip')),
            optional.length === 0
              ? null
              : h(Button, { key: 'all', onClick: () => void onInstall(true), disabled: busy }, t('panel.installOptional')),
            h(Button, { key: 'ok', kind: 'primary', onClick: () => void onInstall(false), disabled: busy }, t('panel.install')),
          ],
        },
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.pluginsBody')),
        hasGaps
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              missing.map((entry) =>
                h(
                  'div',
                  { key: entry.name, style: { display: 'flex', gap: 8, alignItems: 'center' } },
                  h(Badge, { tone: 'error' }, t('panel.required')),
                  h('span', { style: { fontFamily: T.mono, fontSize: 12 } }, entry.spec),
                ),
              ),
              optional.map((entry) =>
                h(
                  'div',
                  { key: entry.name, style: { display: 'flex', gap: 8, alignItems: 'center' } },
                  h(Badge, { tone: 'neutral' }, t('panel.optional')),
                  h('span', { style: { fontFamily: T.mono, fontSize: 12, color: T.labelSecondary } }, entry.spec),
                ),
              ),
            )
          : h('div', { style: { fontSize: 12, color: T.labelTertiary } }, t('panel.noPlugins')),
        conflictList.length === 0
          ? null
          : h(
              'div',
              { style: { marginTop: 12, borderTop: `1px solid ${T.borderL1}`, paddingTop: 10 } },
              h('div', { style: { fontSize: 12, color: T.warn, fontWeight: 600 } }, t('panel.conflict')),
              h('div', { style: { fontSize: 12, color: T.labelSecondary, marginTop: 4 } }, t('panel.conflictBody')),
              conflictList.map((item) =>
                h(
                  'div',
                  { key: item.name, style: { fontSize: 12, marginTop: 8, paddingLeft: 8, borderLeft: `2px solid ${T.warn}` } },
                  h('div', { style: { fontFamily: T.mono, color: T.labelPrimary } }, item.name),
                  (item.reasons ?? []).map((reason, i) =>
                    h('div', { key: i, style: { color: T.labelSecondary, marginTop: 2 } }, serverText(reason, t)),
                  ),
                  typeof item.advice === 'string' && item.advice !== ''
                    ? h('div', { style: { color: T.labelPrimary, marginTop: 4 } }, `${t('panel.conflictAdvice')}: ${serverText(item.advice, t)}`)
                    : null,
                ),
              ),
            ),
      )
    }

    /** Health gate before launch: show what is broken and rebuild transactionally. */
    function ProfileHealthDialog({ t, root, workspace, health, message, initialPassword, onClose, onRepaired }) {
      const [password, setPassword] = React.useState(initialPassword ?? '')
      const [working, setWorking] = React.useState(false)
      const [err, setErr] = React.useState('')
      const errors = Array.isArray(health?.errors) ? health.errors : []
      const repairable = health?.repairable === true
      const repair = async () => {
        if (working || !repairable) return
        setWorking(true)
        setErr('')
        try {
          const result = await request('/repair', {
            root,
            id: workspace.id,
            password,
          })
          if (result !== undefined && result !== null && result.ok === true) {
            await onRepaired()
            return
          }
          setErr(serverText(String(result?.output ?? '').split('\n').filter(Boolean).slice(-1)[0] ?? '', t) || t('panel.profileHealthFailed'))
        } catch (failure) {
          setErr(errorMessageOf(failure, t))
        } finally {
          setWorking(false)
        }
      }
      return h(
        Modal,
        {
          title: `${t('panel.profileHealthTitle')} · ${workspace.name}`,
          onClose: working ? () => {} : onClose,
          width: 520,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose, disabled: working }, t('panel.cancel')),
            repairable
              ? h(Button, { key: 'repair', kind: 'primary', onClick: () => void repair(), disabled: working }, working ? t('panel.profileHealthRepairing') : t('panel.profileHealthRepair'))
              : null,
          ],
        },
        h('div', { style: { fontSize: 12, color: T.labelSecondary, lineHeight: '20px' } }, serverText(message ?? '', t) || t('panel.profileHealthBody')),
        h('div', { style: { fontSize: 12, fontWeight: 600, color: T.labelPrimary } }, t('panel.profileHealthErrors')),
        h(
          'ul',
          { style: { margin: 0, paddingLeft: 18, maxHeight: 220, overflow: 'auto', fontSize: 12, color: T.error, lineHeight: '20px' } },
          errors.map((item, index) => {
            const key = `health.${item.code}`
            const label = t(key)
            const text = label !== key ? label : serverText(item.message ?? '', t)
            return h('li', { key: `${item.code}:${item.name ?? index}` }, text)
          }),
        ),
        repairable
          ? h('div', { style: { fontSize: 12, color: T.labelSecondary, lineHeight: '20px' } }, t('panel.profileHealthWarning'))
          : h('div', { style: { fontSize: 12, color: T.warn, lineHeight: '20px' } }, t('panel.profileHealthUnrepairable')),
        repairable && workspace.passwordProtected === true
          ? h(Field, { label: t('panel.workspacePassword') }, h(PasswordField, {
              t,
              value: password,
              onChange: setPassword,
              placeholder: t('panel.workspacePasswordPlaceholder'),
            }))
          : null,
        err === '' ? null : h('div', { style: { fontSize: 12, color: T.error, wordBreak: 'break-word' } }, err),
      )
    }

    /** The URL of a freshly launched portable instance, plus its pinned port. */
    function LaunchedDialog({ t, workspace, url, port, portError: initialPortError, pending, onClose, onRetry, onChangePort }) {
      const [copied, setCopied] = React.useState(false)
      // The box mirrors the saved port; an empty box means "auto-assign", and
      // nothing is persisted for that case (same as before this feature).
      const [portText, setPortText] = React.useState(port == null ? '' : String(port))
      const [busyPort, setBusyPort] = React.useState(false)
      const [portError, setPortError] = React.useState(initialPortError ?? '')
      const [portNotice, setPortNotice] = React.useState('')
      const copy = async () => {
        try {
          await navigator.clipboard.writeText(url)
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        } catch {
          setCopied(false)
        }
      }
      const submitPort = async () => {
        if (busyPort === true) return
        const text = String(portText ?? '').trim()
        let next = null
        if (text !== '') {
          if (!/^\d+$/.test(text) || Number(text) < 1024 || Number(text) > 65535) {
            setPortError(t('panel.portInvalid'))
            setPortNotice('')
            return
          }
          next = Number(text)
        }
        // Typing the port that is already saved is a no-op (user m18116):
        // restarting the instance to land on the same number only costs the
        // user their session, so say so instead of acting.
        if (next !== null && port != null && next === port) {
          setPortError('')
          setPortNotice(t('panel.portSame'))
          return
        }
        setBusyPort(true)
        setPortError('')
        setPortNotice('')
        try {
          const result = await onChangePort(next)
          if (result !== undefined && result.ok === true && result.stage === 'port-same') {
            setPortNotice(t('panel.portSame'))
          } else if (result !== undefined && result.ok === true) {
            setPortText(next == null ? '' : String(next))
            setPortNotice(next == null ? t('panel.portAuto') : t('panel.portSaved'))
          } else {
            // The Host names the exact reason ("端口被占用，请更换端口。"),
            // so show its text and let the user fix the number in place.
            setPortError(serverText(result?.message ?? '', t) || t('panel.portBusy'))
          }
        } finally {
          setBusyPort(false)
        }
      }
      const portRow = h(
        'div',
        { style: { marginTop: 14 } },
        h('div', { style: { fontSize: 12, color: T.labelSecondary, marginBottom: 4 } }, t('panel.fixedPort')),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('input', {
            type: 'text',
            inputMode: 'numeric',
            value: portText,
            placeholder: t('panel.fixedPortPlaceholder'),
            'aria-label': t('panel.fixedPort'),
            disabled: busyPort === true,
            onChange: (event) => {
              setPortText(event.target.value)
              setPortError('')
              setPortNotice('')
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter') void submitPort()
            },
            style: {
              // Short on purpose (user m18116): a full-width box pushed the
              // button against the footer actions and invited misclicks.
              width: 120,
              flex: '0 0 auto',
              minWidth: 0,
              height: 30,
              boxSizing: 'border-box',
              padding: '0 10px',
              border: `0.5px solid ${portError === '' ? T.border : T.error}`,
              borderRadius: T.radius,
              background: T.bgBase,
              color: T.labelPrimary,
              font: `13px/20px ${T.font}`,
              outline: 'none',
            },
          }),
          h(
            Button,
            { kind: 'primary', onClick: () => void submitPort() },
            busyPort === true ? t('panel.changingPort') : t('panel.changePort'),
          ),
        ),
        // The accepted range and what an empty box means belong next to the
        // field itself, not only in a placeholder that typing erases (m18190).
        h('div', { style: { marginTop: 6, fontSize: 12, color: T.labelTertiary } }, t('panel.fixedPortHint')),
        portError === ''
          ? null
          : h('div', { style: { marginTop: 6, fontSize: 12, color: T.error } }, portError),
        portNotice === ''
          ? null
          : h('div', { style: { marginTop: 6, fontSize: 12, color: T.success } }, portNotice),
      )
      return h(
        Modal,
        {
          title: `${t('panel.open')} · ${workspace.name}`,
          onClose,
          width: 460,
          footer: [
            h(Button, { key: 'close', onClick: onClose }, t('panel.dismiss')),
            url === ''
              ? h(Button, { key: 'retry', kind: 'primary', onClick: () => void onRetry() }, t('panel.retry'))
              : h(Button, { key: 'copy', onClick: () => void copy() }, copied ? t('panel.copied') : t('panel.copy')),
            url === ''
              ? null
              : h(
                  'a',
                  {
                    key: 'open',
                    href: url,
                    target: '_blank',
                    rel: 'noopener',
                    style: {
                      display: 'inline-flex',
                      alignItems: 'center',
                      height: 28,
                      padding: '0 12px',
                      borderRadius: T.radius,
                      background: T.brand,
                      color: 'var(--dsw-alias-bg-base, #fff)',
                      font: `13px/20px ${T.font}`,
                      textDecoration: 'none',
                    },
                  },
                  t('panel.openInstance'),
                ),
          ],
        },
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.launchUrl')),
        h(
          'div',
          {
            style: {
              padding: '8px 10px',
              borderRadius: T.radius,
              background: T.bgLayer2,
              font: `12px/18px ${T.mono}`,
              wordBreak: 'break-all',
              color: T.labelPrimary,
            },
          },
          pending ? t('panel.opening') : url,
        ),
        portRow,
      )
    }

    /** Ask before copying this machine's DSH account onto the volume. */
    function AccountDialog({ t, volume, onClose, onSubmit }) {
      const [busy, setBusy] = React.useState(false)
      return h(
        Modal,
        {
          title: t('panel.accountImport'),
          onClose,
          width: 460,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, {
              key: 'ok',
              kind: 'primary',
              disabled: busy,
              onClick: async () => {
                if (busy) return
                setBusy(true)
                try {
                  await onSubmit()
                } finally {
                  setBusy(false)
                }
              },
            }, busy ? t('panel.working') : t('panel.accountImport')),
          ],
        },
        h('div', { style: { fontSize: 12, color: T.labelSecondary, lineHeight: '20px' } }, t('panel.accountBody')),
        h(
          'div',
          {
            style: {
              marginTop: 8,
              padding: '8px 10px',
              borderRadius: T.radius,
              background: T.bgLayer2,
              font: `12px/18px ${T.mono}`,
              wordBreak: 'break-all',
              color: T.labelPrimary,
            },
          },
          volume.account?.portableHome ?? volume.root,
        ),
      )
    }

    /** Yes/no confirmation. */
    function ConfirmDialog({ t, title, body, confirmLabel, danger, onClose, onConfirm }) {
      const [busy, setBusy] = React.useState(false)
      return h(
        Modal,
        {
          title,
          onClose,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, {
              key: 'ok',
              kind: danger ? 'danger' : 'primary',
              onClick: async () => {
                if (busy) return
                setBusy(true)
                try {
                  await onConfirm()
                } finally {
                  setBusy(false)
                }
              },
              disabled: busy,
            }, confirmLabel),
          ],
        },
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, body),
      )
    }

    /** Move a workspace to another portable root. */
    function MigrateDialog({ t, volume, workspace, volumes, onClose, onSubmit }) {
      const others = volumes.filter((entry) => entry.root.toLowerCase() !== volume.root.toLowerCase()).map((entry) => entry.root)
      const [toRoot, setToRoot] = React.useState(others[0] ?? '')
      const [move, setMove] = React.useState(false)
      const [password, setPassword] = React.useState('')
      const [submitting, setSubmitting] = React.useState(false)
      const needsPassword = workspace.passwordProtected === true
      const submit = async () => {
        if (submitting || toRoot.trim() === '') return
        if (needsPassword && password.trim() === '') return
        setSubmitting(true)
        try {
          await onSubmit(toRoot.trim(), move, password)
        } finally {
          setSubmitting(false)
        }
      }
      return h(
        Modal,
        {
          title: `${t('panel.migrate')} · ${workspace.name}`,
          onClose,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, {
              key: 'ok',
              kind: 'primary',
              onClick: () => void submit(),
              disabled: submitting || toRoot.trim() === '' || (needsPassword && password.trim() === ''),
            }, submitting ? t('panel.migrating') : t('panel.migrateGo')),
          ],
        },
        h(Field, { label: t('panel.moveTo') }, h(TextField, {
          value: toRoot,
          onChange: setToRoot,
          placeholder: t('panel.rootPlaceholder'),
          autoFocus: !needsPassword,
        })),
        needsPassword
          ? h(Field, { label: t('panel.migratePasswordLabel') }, h(PasswordField, {
              t,
              value: password,
              onChange: setPassword,
              placeholder: t('panel.migratePasswordPlaceholder'),
              autoFocus: true,
              onEnter: () => void submit(),
            }))
          : null,
        others.length === 0
          ? null
          : h(
              'div',
              { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              others.map((root) =>
                h(Button, { key: root, onClick: () => setToRoot(root) }, root),
              ),
            ),
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: T.labelSecondary } },
          h('input', {
            type: 'checkbox',
            checked: move,
            onChange: (event) => setMove(event.target.checked),
          }),
          t('panel.migrateMove'),
        ),
      )
    }

    /**
     * Delete requires the exact acknowledgement phrase AND the workspace
     * password (empty when the workspace has none). The Host validates both
     * again, so typing the phrase is mandatory even via a raw HTTP call.
     */
    function DeleteDialog({ t, workspace, busy, onClose, onSubmit }) {
      const phrase = t('panel.deletePhraseHint')
      const [typed, setTyped] = React.useState('')
      const [password, setPassword] = React.useState('')
      const [submitting, setSubmitting] = React.useState(false)
      const exact = typed === phrase
      const submit = async () => {
        if (submitting || !exact) return
        setSubmitting(true)
        try {
          await onSubmit(typed, password)
        } finally {
          setSubmitting(false)
        }
      }
      return h(
        Modal,
        {
          title: `${t('panel.delete')} · ${workspace.name}`,
          onClose,
          width: 460,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, {
              key: 'ok',
              kind: 'danger',
              onClick: () => void submit(),
              disabled: submitting || busy === true || !exact,
            }, submitting ? t('panel.working') : t('panel.deleteNow')),
          ],
        },
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.deletePhrase')),
        h(
          'div',
          {
            style: {
              margin: '8px 0 4px',
              padding: '8px 10px',
              borderRadius: T.radius,
              background: T.bgLayer2,
              font: `12px/18px ${T.mono}`,
              color: T.labelPrimary,
              userSelect: 'none',
            },
          },
          phrase,
        ),
        h(Field, { label: t('panel.deletePhraseLabel') }, h(TextField, {
          value: typed,
          onChange: setTyped,
          placeholder: phrase,
          autoFocus: true,
        })),
        h(Field, { label: t('panel.deletePasswordLabel') }, h(PasswordField, {
          t,
          value: password,
          onChange: setPassword,
          placeholder: t('panel.deletePasswordPlaceholder'),
          onEnter: () => void submit(),
        })),
      )
    }

    /** Change (or clear) the workspace password after verifying the old one. */
    function ChangePasswordDialog({ t, workspace, busy, onClose, onSubmit }) {
      const [oldPassword, setOldPassword] = React.useState('')
      const [newPassword, setNewPassword] = React.useState('')
      const [confirmPassword, setConfirmPassword] = React.useState('')
      const [hint, setHint] = React.useState(workspace.passwordHint ?? '')
      const [mismatch, setMismatch] = React.useState(false)
      const [submitting, setSubmitting] = React.useState(false)
      const submit = async () => {
        if (submitting) return
        if (newPassword !== confirmPassword) {
          setMismatch(true)
          return
        }
        setMismatch(false)
        setSubmitting(true)
        try {
          await onSubmit(oldPassword, newPassword, confirmPassword, hint)
        } finally {
          setSubmitting(false)
        }
      }
      return h(
        Modal,
        {
          title: `${t('panel.changePasswordTitle')} · ${workspace.name}`,
          onClose,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, {
              key: 'ok',
              kind: 'primary',
              onClick: () => void submit(),
              disabled: submitting || busy === true,
            }, submitting ? t('panel.working') : t('panel.changePassword')),
          ],
        },
        h(Field, { label: t('panel.oldPassword') }, h(PasswordField, {
          t,
          value: oldPassword,
          onChange: setOldPassword,
          placeholder: t('panel.oldPasswordPlaceholder'),
          autoFocus: true,
        })),
        h(Field, { label: t('panel.newPassword') }, h(PasswordField, {
          t,
          value: newPassword,
          onChange: (value) => { setNewPassword(value); setMismatch(false) },
          placeholder: t('panel.newPasswordPlaceholder'),
        })),
        h(Field, { label: t('panel.confirmNewPassword') }, h(PasswordField, {
          t,
          value: confirmPassword,
          onChange: (value) => { setConfirmPassword(value); setMismatch(false) },
          placeholder: t('panel.confirmNewPasswordPlaceholder'),
          onEnter: () => void submit(),
        })),
        h(Field, { label: t('panel.hintLabel') }, h(TextField, { value: hint, onChange: setHint, placeholder: t('panel.hintPlaceholder') })),
        mismatch
          ? h('div', { style: { color: T.error, fontSize: 12 } }, t('panel.passwordMismatch'))
          : null,
      )
    }

    /** Reset a forgotten password with the one-time recovery code (0.1.4). */
    function ForgotPasswordDialog({ t, volume, workspace, onClose, onDone }) {
      const [recoveryCode, setRecoveryCode] = React.useState('')
      const [newPassword, setNewPassword] = React.useState('')
      const [confirmPassword, setConfirmPassword] = React.useState('')
      const [hint, setHint] = React.useState('')
      const [mismatch, setMismatch] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [err, setErr] = React.useState('')
      const submit = async () => {
        if (busy) return
        if (newPassword !== confirmPassword) { setMismatch(true); return }
        setMismatch(false); setBusy(true); setErr('')
        try {
          const r = await request('/password/recover', {
            root: volume.root, id: workspace.id, recoveryCode: recoveryCode.trim(),
            newPassword, confirmPassword, hint: hint.trim(),
          })
          await onDone(r)
        } catch (e) { setErr(errorMessageOf(e, t)) }
        finally { setBusy(false) }
      }
      return h(Modal, {
        title: t('panel.recoverTitle'), onClose, width: 460,
        footer: [
          h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
          h(Button, { key: 'ok', kind: 'primary', onClick: () => void submit(), disabled: busy }, busy ? t('panel.working') : t('panel.recoverGo')),
        ],
      },
        h('div', { style: { fontSize: 12, color: T.labelSecondary, lineHeight: '20px' } }, t('panel.recoverBody')),
        h(Field, { label: t('panel.recoveryCodeLabel') }, h(TextField, { value: recoveryCode, onChange: setRecoveryCode, placeholder: t('panel.recoveryCodePlaceholder'), autoFocus: true })),
        h(Field, { label: t('panel.newPassword') }, h(PasswordField, { t, value: newPassword, onChange: (v) => { setNewPassword(v); setMismatch(false) }, placeholder: t('panel.newPasswordPlaceholder') })),
        h(Field, { label: t('panel.confirmNewPassword') }, h(PasswordField, { t, value: confirmPassword, onChange: (v) => { setConfirmPassword(v); setMismatch(false) }, placeholder: t('panel.confirmNewPasswordPlaceholder'), onEnter: () => void submit() })),
        h(Field, { label: t('panel.hintLabel') }, h(TextField, { value: hint, onChange: setHint, placeholder: t('panel.hintPlaceholder') })),
        mismatch ? h('div', { style: { color: T.error, fontSize: 12 } }, t('panel.passwordMismatch')) : null,
        err ? h('div', { style: { color: T.error, fontSize: 12 } }, err) : null,
      )
    }

    /** Show a freshly minted one-time recovery code exactly once (0.1.4). */
    function RecoveryDialog({ t, code, hint, onClose }) {
      return h(Modal, {
        title: t('panel.recoveryTitle'), onClose, width: 460,
        footer: [h(Button, { key: 'ok', kind: 'primary', onClick: onClose }, t('panel.recoveryGotIt'))],
      },
        h('div', { style: { fontSize: 12, color: T.warn, lineHeight: '20px' } }, t('panel.recoveryWarn')),
        h(Field, { label: t('panel.recoveryCodeLabel') },
          h('div', { style: { padding: '8px 10px', borderRadius: T.radius, background: T.bgLayer2, font: '15px/22px ' + T.mono, letterSpacing: '1px', userSelect: 'all' } }, code)),
        hint && hint !== '' ? h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.hintLabel') + '：' + hint) : null,
      )
    }

    /** Declare a plugin that should be installed on the portable profile. */
    function AddPluginDialog({ t, workspace, busy, onClose, onSubmit }) {
      const [spec, setSpec] = React.useState('')
      const [optional, setOptional] = React.useState(false)
      const [password, setPassword] = React.useState('')
      const [submitting, setSubmitting] = React.useState(false)
      const submit = async () => {
        if (submitting || spec.trim() === '') return
        setSubmitting(true)
        try {
          await onSubmit(spec.trim(), optional, password)
        } finally {
          setSubmitting(false)
        }
      }
      return h(
        Modal,
        {
          title: `${t('panel.addPluginTitle')} · ${workspace.name}`,
          onClose,
          width: 460,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, {
              key: 'ok',
              kind: 'primary',
              onClick: () => void submit(),
              disabled: submitting || busy === true || spec.trim() === '',
            }, submitting ? t('panel.working') : t('panel.addPlugin')),
          ],
        },
        h('div', { style: { fontSize: 12, color: T.labelSecondary, lineHeight: '20px' } }, t('panel.addPluginBody')),
        h(Field, { label: t('panel.pluginSpec') }, h(TextField, {
          value: spec,
          onChange: setSpec,
          placeholder: t('panel.pluginSpecPlaceholder'),
          autoFocus: true,
          onEnter: () => void submit(),
        })),
        h(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: T.labelSecondary } },
          h('input', {
            type: 'checkbox',
            checked: optional,
            onChange: (event) => setOptional(event.target.checked),
          }),
          t('panel.addPluginOptional'),
        ),
        workspace.passwordProtected === true
          ? h(Field, { label: t('panel.workspacePassword') }, h(PasswordField, {
              t,
              value: password,
              onChange: setPassword,
              placeholder: t('panel.workspacePasswordPlaceholder'),
            }))
          : null,
      )
    }
    /** Collapsed-by-default list of declared plugins for one workspace card.
     *  Each card keeps its own open/closed state; expanding reveals the pills
     *  and a small "x" that asks the Host to drop that declared entry. */
    function DeclaredPlugins({ t, plugins, onRemove }) {
      const [open, setOpen] = React.useState(false)
      const list = Array.isArray(plugins) ? plugins : []
      if (list.length === 0) return null
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { fontSize: 11, color: T.labelTertiary } }, `${t('panel.declaredPlugins')} (${list.length})`),
          h(Button, { onClick: () => setOpen(!open) }, open ? t('panel.declaredCollapse') : t('panel.declaredExpand')),
        ),
        open
          ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              list.map((entry) =>
                h('span', { key: entry.name, style: { display: 'inline-flex', alignItems: 'center', gap: 2 } },
                  h(Badge, { tone: 'neutral' }, entry.optional ? `${entry.name} (${t('panel.optional')})` : entry.name),
                  h('button', {
                    type: 'button',
                    title: t('panel.declaredRemove'),
                    'aria-label': `${t('panel.declaredRemove')} ${entry.name}`,
                    onClick: () => onRemove(entry),
                    style: { border: 'none', background: 'transparent', color: T.labelTertiary, cursor: 'pointer', padding: '0 3px', fontSize: 13, lineHeight: 1 },
                  }, '×'),
                ),
              ),
            )
          : null,
      )
    }

    /** Remove one declared plugin entry. The Host guards /update with the
     *  workspace password, so a protected workspace must supply it here. */
    function RemoveDeclaredDialog({ t, volume, workspace, entry, onClose, onDone }) {
      const [password, setPassword] = React.useState('')
      const [err, setErr] = React.useState('')
      const [submitting, setSubmitting] = React.useState(false)
      const submit = async () => {
        if (submitting) return
        setSubmitting(true)
        setErr('')
        try {
          const remaining = (workspace.plugins ?? []).filter((p) => p.name !== entry.name)
          const result = await request('/update', {
            root: volume.root,
            id: workspace.id,
            password,
            plugins: remaining,
          })
          if (result && result.ok === true) {
            onDone()
            return
          }
          setErr(serverText(String(result?.message ?? '').split('\n').slice(-3).join(' '), t) || t('error.unknown'))
        } catch (failure) {
          setErr(errorMessageOf(failure, t))
        } finally {
          setSubmitting(false)
        }
      }
      return h(
        Modal,
        {
          title: `${t('panel.declaredRemoveTitle')} · ${workspace.name}`,
          onClose,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, {
              key: 'ok', kind: 'danger', onClick: () => void submit(), disabled: submitting,
            }, submitting ? t('panel.working') : t('panel.declaredRemoveGo')),
          ],
        },
        h('div', { style: { fontSize: 12, color: T.labelSecondary, lineHeight: '20px' } }, t('panel.declaredRemoveBody')),
        h('div', { style: { fontSize: 12, fontFamily: T.mono, color: T.labelPrimary, wordBreak: 'break-all' } }, `${entry.name}${entry.version ? `@${entry.version}` : ''}`),
        workspace.passwordProtected === true
          ? h(Field, { label: t('panel.workspacePassword') }, h(PasswordField, {
              t,
              value: password,
              onChange: setPassword,
              placeholder: t('panel.workspacePasswordPlaceholder'),
              autoFocus: true,
              onEnter: () => void submit(),
            }))
          : null,
        err === '' ? null : h('div', { style: { fontSize: 12, color: T.error } }, err),
      )
    }

    // #endregion

    /**
     * The client half only needs slots and locale; every other service
     * (`sessions`, `uiWorkspace`, …) is read lazily so a missing one degrades
     * the page instead of blocking it.
     */

    /** Rename an existing workspace (0.1.3). */
    function RenameDialog({ t, volume, workspace, onClose, onDone }) {
      const [name, setName] = React.useState(workspace.name ?? '')
      const [password, setPassword] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [err, setErr] = React.useState('')
      const submit = async () => {
        if (busy || name.trim() === '') return
        setBusy(true); setErr('')
        try {
          await request('/update', { root: volume.root, id: workspace.id, name: name.trim(), password })
          await onDone(t('panel.renamed'))
        } catch (e) { setErr(errorMessageOf(e, t)) }
        finally { setBusy(false) }
      }
      return h(Modal, {
        title: t('panel.renameTitle'), onClose, width: 420,
        footer: [
          h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
          h(Button, { key: 'ok', kind: 'primary', onClick: () => void submit(), disabled: busy || name.trim() === '' }, busy ? t('panel.working') : t('panel.renameGo')),
        ],
      },
        h(Field, { label: t('panel.name') }, h(TextField, { value: name, onChange: setName, autoFocus: true, onEnter: () => void submit() })),
        workspace.passwordProtected === true
          ? h(Field, { label: t('panel.workspacePassword') }, h(PasswordField, { t, value: password, onChange: setPassword, placeholder: t('panel.workspacePasswordPlaceholder'), onEnter: () => void submit() }))
          : null,
        err ? h('div', { style: { color: T.error, fontSize: 12 } }, err) : null,
      )
    }

    /**
     * Progress window shown while a workspace open is copying files.
     *
     * The first open after an upgrade can move tens of thousands of files, and
     * the panel used to show nothing but a disabled button for the whole time.
     * This makes the work visible: the phase being copied, the file counter and
     * a bar that only claims a percentage once the Host has reported a total.
     *
     * It is deliberately not a modal: the copy is already running and there is
     * nothing to decide, so blocking the rest of the panel would only make a
     * slow migration feel like a frozen window.
     */
    function OpenProgress({ t, progress }) {
      const done = Number.isFinite(progress.done) ? progress.done : 0
      const total = Number.isFinite(progress.total) ? progress.total : 0
      const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
      const phase = progress.phase === 'import'
        ? t('panel.progressImport')
        : progress.phase === 'profile'
          ? t('panel.progressProfile')
          : progress.phase === 'start' || progress.phase === ''
            ? t('panel.progressStart')
            : t('panel.progressCopying', { name: progress.phase })
      const seconds = Math.max(0, Math.round((progress.elapsedMs ?? 0) / 1000))
      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: '10px 12px',
            border: `0.5px solid ${T.borderL1}`,
            borderRadius: T.radius,
            background: T.bgLayer2,
            fontSize: 12,
          },
        },
        h('div', { style: { color: T.labelPrimary } }, phase),
        total > 0
          ? h(
              'div',
              { style: { height: 4, borderRadius: 2, background: T.borderL1, overflow: 'hidden' } },
              h('div', { style: { width: `${percent}%`, height: '100%', background: T.brand, transition: 'width 200ms linear' } }),
            )
          : null,
        h(
          'div',
          { style: { color: T.labelTertiary } },
          total > 0
            ? t('panel.progressCount', { done, total, percent, seconds })
            : t('panel.progressCountUnknown', { done, seconds }),
        ),
        h('div', { style: { color: T.labelTertiary } }, t('panel.progressHint')),
      )
    }

    /** Migrate a multi-selection of sessions between containers (0.1.3). */
    function SessionMigrateDialog({ t, volume, workspace, volumes, onClose, onDone }) {
      // A locked workspace must be verified BEFORE any session title is listed.
      const needsGate = workspace.passwordProtected === true
      const [verified, setVerified] = React.useState(!needsGate)
      const [gatePassword, setGatePassword] = React.useState('')
      const [accessPassword, setAccessPassword] = React.useState('')
      const [gateErr, setGateErr] = React.useState('')
      const [gateBusy, setGateBusy] = React.useState(false)
      const [sourceKind, setSourceKind] = React.useState('workspace')
      const [sessions, setSessions] = React.useState([])
      const [selected, setSelected] = React.useState([])
      const [destKey, setDestKey] = React.useState('')
      const [move, setMove] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [err, setErr] = React.useState('')
      const sourceSpec = sourceKind === 'local'
        ? { kind: 'local' }
        : { kind: 'portable', root: volume.root, id: workspace.id }
      const destOptions = []
      for (const v of volumes || []) {
        for (const w of (v.workspaces || [])) {
          // Never offer the very workspace we are copying from as a destination.
          if (sourceKind === 'workspace' && v.root === volume.root && w.id === workspace.id) continue
          destOptions.push({ key: v.root + '::' + w.id, label: v.root + ' / ' + w.name, spec: { kind: 'portable', root: v.root, id: w.id } })
        }
      }
      if (sourceKind !== 'local') destOptions.push({ key: 'local', label: t('panel.localWorkspace'), spec: { kind: 'local' } })
      const dest = destOptions.find((o) => o.key === destKey)
      const verifyGate = async () => {
        if (gateBusy) return
        setGateBusy(true); setGateErr('')
        try {
          await request('/password/verify', { root: volume.root, id: workspace.id, password: gatePassword })
          setAccessPassword(gatePassword)
          setVerified(true)
        } catch (e) { setGateErr(errorMessageOf(e, t)) }
        finally { setGateBusy(false) }
      }
      React.useEffect(() => {
        if (!verified) return
        let alive = true
        setSessions([]); setSelected([]); setErr('')
        request('/sessions/list', { source: sourceSpec, password: accessPassword })
          .then((r) => { if (alive) setSessions(Array.isArray(r.sessions) ? r.sessions : []) })
          .catch((e) => { if (alive) setErr(errorMessageOf(e, t)) })
        return () => { alive = false }
      }, [sourceKind, verified, accessPassword])
      const toggle = (id) => setSelected((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
      const submit = async () => {
        if (busy || selected.length === 0 || dest === undefined) return
        setBusy(true); setErr('')
        try {
          const r = await request('/sessions/migrate', { source: sourceSpec, target: dest.spec, sessionIds: selected, move, password: accessPassword })
          const detail = t('panel.sessionMigratedDetail')
            .replace('{count}', String(r.moved ?? 0))
            .replace('{files}', String(r.projectFiles ?? 0))
            .replace('{attachments}', String(r.attachmentFiles ?? 0))
            .replace('{paths}', String(r.rebased ?? 0))
          await onDone(detail)
        } catch (e) { setErr(errorMessageOf(e, t)) }
        finally { setBusy(false) }
      }
      if (!verified) {
        return h(Modal, {
          title: t('panel.sessionVerifyTitle'), onClose, width: 420,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
            h(Button, { key: 'ok', kind: 'primary', onClick: () => void verifyGate(), disabled: gateBusy }, gateBusy ? t('panel.working') : t('panel.sessionVerifyGo')),
          ],
        },
          h('div', { style: { fontSize: 12, color: T.labelSecondary, lineHeight: '20px' } }, t('panel.sessionVerifyBody')),
          h(Field, { label: t('panel.workspacePassword') }, h(PasswordField, { t, value: gatePassword, onChange: setGatePassword, autoFocus: true, placeholder: t('panel.workspacePasswordPlaceholder'), onEnter: () => void verifyGate() })),
          gateErr ? h('div', { style: { color: T.error, fontSize: 12 } }, gateErr) : null,
        )
      }
      return h(Modal, {
        title: t('panel.sessionMigrateTitle'), onClose, width: 540,
        footer: [
          h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
          h(Button, { key: 'ok', kind: 'primary', onClick: () => void submit(), disabled: busy || selected.length === 0 || dest === undefined }, busy ? t('panel.working') : t('panel.sessionMigrateGo')),
        ],
      },
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.sessionMigrateBody')),
        h('div', { style: { fontSize: 12, color: T.labelTertiary, lineHeight: '18px' } }, t('panel.sessionMigrateRebase')),
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.sessionFrom')),
        h('div', { style: { display: 'flex', gap: 6 } },
          h(Button, { kind: sourceKind === 'workspace' ? 'primary' : 'default', onClick: () => setSourceKind('workspace') }, t('panel.thisWorkspace')),
          h(Button, { kind: sourceKind === 'local' ? 'primary' : 'default', onClick: () => setSourceKind('local') }, t('panel.localWorkspace')),
        ),
        h('div', { style: { maxHeight: 180, overflow: 'auto', border: '0.5px solid ' + T.border, borderRadius: T.radius, padding: 6 } },
          sessions.length === 0 ? h('div', { style: { fontSize: 12, color: T.labelTertiary } }, t('panel.sessionNone')) : null,
          h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 } },
            h('input', { type: 'checkbox', checked: selected.length === sessions.length && sessions.length > 0, onChange: (e) => setSelected(e.target.checked ? sessions.map((s) => s.id) : []) }),
            t('panel.sessionSelectAll'),
          ),
          sessions.map((s) => h('label', { key: s.id, style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 } },
            h('input', { type: 'checkbox', checked: selected.includes(s.id), onChange: () => toggle(s.id) }),
            h('span', null, s.title && s.title !== '' ? s.title : t('panel.sessionNoTitle')),
            h('span', { style: { color: T.labelTertiary, fontFamily: T.mono, fontSize: 11 } }, ' · ' + String(s.id).slice(0, 8)),
          )),
        ),
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.sessionTo')),
        h('div', { style: { maxHeight: 110, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 3 } },
          destOptions.map((o) => h(Button, { key: o.key, kind: destKey === o.key ? 'primary' : 'default', onClick: () => setDestKey(o.key) }, o.label)),
        ),
        h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 } },
          h('input', { type: 'checkbox', checked: move, onChange: (e) => setMove(e.target.checked) }),
          t('panel.sessionMove'),
        ),
        err ? h('div', { style: { color: T.error, fontSize: 12 } }, err) : null,
      )
    }

    /** Backup list, retention settings, manual backup and guarded restore (0.1.3). */
    function BackupDialog({ t, volume, workspace, volumes, onClose, onDone }) {
      const RESTORE_PHRASE = t('panel.restorePhraseHint')
      const [max, setMax] = React.useState('5')
      const [auto, setAuto] = React.useState(false)
      const [attach, setAttach] = React.useState(true)
      const [autoAttach, setAutoAttach] = React.useState(false)
      const [backups, setBackups] = React.useState([])
      const [backupDir, setBackupDir] = React.useState('')
      const [destKey, setDestKey] = React.useState(volume.root + '::' + workspace.id)
      const [typed, setTyped] = React.useState('')
      const [password, setPassword] = React.useState('')
      const [backupPassword, setBackupPassword] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [err, setErr] = React.useState('')
      const [msg, setMsg] = React.useState('')
      const destOptions = []
      for (const v of volumes || []) {
        for (const w of (v.workspaces || [])) {
          destOptions.push({ key: v.root + '::' + w.id, label: v.root + ' / ' + w.name, root: v.root, id: w.id })
        }
      }
      const dest = destOptions.find((o) => o.key === destKey)
      const refresh = () => request('/backups', { roots: (volumes || []).map((v) => v.root) })
        .then((r) => setBackups(Array.isArray(r.backups) ? r.backups : [])).catch(() => {})
      React.useEffect(() => {
        request('/settings', {}).then((r) => {
          setMax(String(r.maxBackups ?? 5))
          setAuto(!!r.autoBackup)
          setAttach(r.backupAttachments !== false)
          setAutoAttach(!!r.autoBackupAttachments)
        }).catch(() => {})
        refresh()
      }, [])
      const saveSettings = async () => {
        if (busy) return
        setBusy(true); setErr(''); setMsg('')
        try {
          await request('/settings', {
            maxBackups: Number(max) || 5,
            autoBackup: auto,
            backupAttachments: attach,
            autoBackupAttachments: autoAttach,
          })
          setMsg(t('panel.settingsSaved'))
        }
        catch (e) { setErr(errorMessageOf(e, t)) } finally { setBusy(false) }
      }
      const makeBackup = async () => {
        if (busy) return
        setBusy(true); setErr(''); setMsg('')
        try { await request('/backup/create', { root: volume.root, id: workspace.id, kind: 'manual', password: backupPassword }); setMsg(t('panel.backupDone')); await refresh() }
        catch (e) { setErr(errorMessageOf(e, t)) } finally { setBusy(false) }
      }
      const kindLabel = (k) => k === 'auto' ? t('panel.backupKindAuto') : k === 'pre-restore' ? t('panel.backupKindPre') : t('panel.backupKindManual')
      const restore = async () => {
        if (busy || typed !== RESTORE_PHRASE || backupDir === '' || dest === undefined) return
        setBusy(true); setErr('')
        try {
          await request('/restore', { root: dest.root, id: dest.id, backupDir, confirmPhrase: typed, password })
          await onDone(t('panel.restoreDone'))
        } catch (e) { setErr(errorMessageOf(e, t)) } finally { setBusy(false) }
      }
      return h(Modal, {
        title: t('panel.backupTitle'), onClose, width: 560,
        footer: [
          h(Button, { key: 'cancel', onClick: onClose }, t('panel.cancel')),
          h(Button, { key: 'ok', kind: 'danger', onClick: () => void restore(), disabled: busy || typed !== RESTORE_PHRASE || backupDir === '' || dest === undefined }, busy ? t('panel.working') : t('panel.restoreNow')),
        ],
      },
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' } },
          h(Field, { label: t('panel.maxBackupCount') }, h(TextField, { value: max, onChange: setMax, type: 'number' })),
          h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 } },
            h('input', { type: 'checkbox', checked: auto, onChange: (e) => setAuto(e.target.checked) }),
            t('panel.autoBackup'),
          ),
          h(Button, { onClick: () => void saveSettings(), disabled: busy }, t('panel.saveSettings')),
          h(Button, { onClick: () => void makeBackup(), disabled: busy }, t('panel.backupNow')),
        ),
        h('div', { style: { display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 } },
          h('label', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            h('input', { type: 'checkbox', checked: attach, onChange: (e) => setAttach(e.target.checked) }),
            t('panel.backupAttachments'),
          ),
          h('label', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            h('input', { type: 'checkbox', checked: autoAttach, onChange: (e) => setAutoAttach(e.target.checked) }),
            t('panel.autoBackupAttachments'),
          ),
        ),
        h('div', { style: { fontSize: 11, color: T.labelTertiary } }, t('panel.backupAttachHint')),
        workspace.passwordProtected === true
          ? h(Field, { label: t('panel.workspacePassword') }, h(PasswordField, { t, value: backupPassword, onChange: setBackupPassword, placeholder: t('panel.workspacePasswordPlaceholder') }))
          : null,
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.backupList')),
        h('div', { style: { maxHeight: 150, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 3 } },
          backups.length === 0 ? h('div', { style: { fontSize: 12, color: T.labelTertiary } }, t('panel.backupEmpty')) : null,
          backups.map((b) => h(Button, { key: b.dir, kind: backupDir === b.dir ? 'primary' : 'default', onClick: () => setBackupDir(b.dir) },
            (b.name || b.workspaceId) + ' · ' + kindLabel(b.kind) + ' · ' + new Date(b.createdAt).toLocaleString() + ' · ' + (b.files ?? 0) + (b.zip === true ? ' · ZIP' : '') + (b.attachments?.mode === 'full' ? ' · ' + t('panel.backupHasAttach') : ''))),
        ),
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.restoreTo')),
        h('div', { style: { maxHeight: 90, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 3 } },
          destOptions.map((o) => h(Button, { key: o.key, kind: destKey === o.key ? 'primary' : 'default', onClick: () => setDestKey(o.key) }, o.label)),
        ),
        h('div', { style: { fontSize: 12, color: T.warn } }, t('panel.restoreWarning')),
        h('div', { style: { fontSize: 12, color: T.labelSecondary } }, t('panel.restorePhrase')),
        h('div', { style: { padding: '6px 10px', borderRadius: T.radius, background: T.bgLayer2, font: '12px/18px ' + T.mono, userSelect: 'none' } }, RESTORE_PHRASE),
        h(Field, { label: t('panel.restorePhraseLabel') }, h(TextField, { value: typed, onChange: setTyped, placeholder: RESTORE_PHRASE })),
        h(Field, { label: t('panel.restorePasswordLabel') }, h(PasswordField, { t, value: password, onChange: setPassword, placeholder: t('panel.restorePasswordPlaceholder') })),
        msg ? h('div', { style: { color: T.success, fontSize: 12 } }, msg) : null,
        err ? h('div', { style: { color: T.error, fontSize: 12 } }, err) : null,
      )
    }
    const inject = ['slots', 'locale']

    /**
     * Client plugin body: dictionaries first, then the two registrations. Each
     * registration is guarded so a Host without the slot keeps the page booting.
     * @param {object} ctx - client root context.
     */
    function apply(ctx) {
      try {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'portable-workspace: dictionaries')
      } catch (error) {
        console.warn('portable-workspace: dictionary registration failed:', error)
      }

      try {
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            { name: 'main', key: PANEL_ID, locale: NS },
            WorkspacePanel,
          ),
        )
      } catch (error) {
        console.warn('portable-workspace: main panel registration failed:', error)
      }

      try {
        const t = typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(NS) : (key) => zh[key] ?? key
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 6,
              locale: NS,
              label: () => t('panel.title'),
            },
            ({ size }) => h(Icon, { size: size ?? 16 }),
          ),
        )
      } catch (error) {
        console.warn('portable-workspace: sidebar row registration failed:', error)
      }
    }

    return { inject, apply, name: NS }
  },
})
