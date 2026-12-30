# daily_stats

这个 tosu 插件整合了多项功能，包括暂停计数、重试计数、段位显示、实时段位显示等。即使退出游戏，部分数据也不会立即清除，而是保留到每天 24:00 统一重置；插件内附有四个 bat 脚本，用于记录每日游玩数据：需要的可以直接使用，不需要的也可以直接删除（各脚本的作用见下文）。

Rework SR 与主要 pattern 的计算模块整合自 ManiaMapAnalyser；LN 占比 / LN 段位与实时分段段位徽章整合自 ManiaLiveDan。

![preview](preview.png)




## 设置项

| 设置                 | 说明                                                                         |
| ------------------ | -------------------------------------------------------------------------- |
| Accent color       | 主题色，默认是 osu! 粉 `#ff66aa`，改成别的颜色后渐变、曲线、状态点、大字、PP 强调色都会跟着变。                  |
| Show background    | 默认开。背景显示当前选中谱面的曲绘，没有曲绘时是粉色半透明；关闭后不显示任何背景，只留文字和小组件。                         |
| Show NPS graph     | 默认开。关闭后右侧只保留 `NPS`、`MAX` 数字。                                               |
| Hide while playing | 默认关。开启后，**实际游玩中**整张卡片会隐藏（OBS 里完全透明，不显示任何内容），暂停、结算、选歌、主菜单时照常显示；数据统计与写入不受影响。 |



| 文件                       | 作用                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Enable Auto-start.bat`  | 一次性设置：把写入器注册为当前 Windows 用户的开机隐藏自启（`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `DailyStatsWriter`），并立刻在后台启动。之后开机就会自动运行，不用再点任何 bat。移动插件目录后重新运行一次即可更新路径。 |
| `Disable Auto-start.bat` | 取消写入器的开机自启（不会关闭当前正在运行的写入器）。                                                                                                                                       |
| `Start Stats Writer.bat` | 手动在后台启动写入器（不想开机自启时用；已在运行则直接提示）。                                                                                                                                   |
| `Clear Daily Stats.bat`  | 一键清空当天数据：写入 `stats\reset.flag` 让 overlay 约 2 秒内把游戏内计数归零，同时让写入器把当天 `stats\<日期>.md` 的所有数值归零重写。**不会删除文档**，历史日期的文档也不会动；写入器没运行时脚本会自动启动它。                               |

- **AI-assisted development:** Tencent WorkBuddy + DeepSeek

## 来源与致谢

- [tosu](https://github.com/tosuapp/tosu) — osu! 数据接口与 overlay 运行环境
- [ManiaMapAnalyser](https://github.com/LeoBlackMT/osumania_map_analyser) by Leo_Black（MIT）— Rework 估算、DAN 段位与 pattern 分类（`js/mania/`，详情见 `js/mania/NOTICE.md`；其中 Sunny Rework 算法来自 Star-Rating-Rebirth by sunnyxxy）
- [ManiaLiveDan](https://github.com/M1ra1Fx/ManiaLiveDan) by MiraiFx（MIT）— LN 占比、LN 段位、分段徽章与徽章素材（`js/mld/`、`assets/dan/`，详情见 `js/mld/NOTICE.md`）

分享给他人时请保留以上来源文件与 `NOTICE.md`。
