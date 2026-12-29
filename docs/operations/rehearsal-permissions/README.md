# 排练权限升级

先在隔离副本应用 0066。比对每条活跃成员记录的 `permissions`、`management_scope` 中的 `editDriveInfo` 与新列 `manage_exercises`、`grant_exercises`。仅复制显式权，拥有者身份不落入授权。两列曲目单权初始均为 0，旧文件权按动作继续生效。移除成员清空四列。请拥有者复核原改名授权及受托范围。

上线时在权限编辑暂停期间先迁移数据库，再切换 Worker，核对一致后恢复编辑，最后更新客户端。旧 Worker 仍把改名视为管理练习题，开始独立授权后不可直接回退旧 Worker。出现差异时暂停权限与官方题写入，保留新列和变更记录，前向修复。不要从旧字段重复回填。

成员列表及权限 PUT 使用 `rehearsal=1`，与 `credits=1` 独立协商。未协商时保留隐藏权，拒绝注入新键，旧端改动改名权或其转授权返回 409 `upgrade_required`。旧版无法展示新说明时须先更新。读取乐谱使用可选的 `canManageExercises` 和 `canArrangeSetlists`，离线副本仅供展示，写入按当前成员身份和权限复核。
