# 像素舰船贴图

这里放棋盘上的舰船图。现在的 5 个 SVG 是占位像素船，可以直接替换。

## 替换方法

- 保持文件名不变，直接覆盖同名文件即可：`carrier.svg`、`battleship.svg`、
  `cruiser.svg`、`submarine.svg`、`destroyer.svg`。
- 推荐用**透明背景 PNG / SVG**，**横向、船头朝右**。
- 按每格 30px 画，推荐尺寸：航母 150×30、战列舰 120×30、巡洋舰 90×30、
  驱逐舰 90×30、潜艇 60×30。
- 竖放时页面会自动旋转 90°，不用另画竖版。
- 如果你换成 PNG，把 `style.css` 里对应 `background-image` 的 `.svg` 改成 `.png`。

打包时整个 `assets/ships/` 目录会一起上传，新增文件不用改别的地方。
