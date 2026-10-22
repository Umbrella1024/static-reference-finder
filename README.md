# static-reference-finder

Cocos Creator 静态引用查找器。在资源管理器中右键资源，选择 **查找引用**；也可使用扩展菜单入口。

支持所有资源类型作为引用方，包括材质、动画、图集、模型、自定义资源、Prefab 与 Scene。扫描 UUID、Meta 导入设置及 Creator 导入依赖记录，点击结果打开相应资源。扫描不修改资源。

支持中文与英文，跟随 Creator 的界面语言。

完整扫描边界、验证命令及重载步骤见 [维护说明](../../docs/developer/tools/static-reference-finder.md)。
