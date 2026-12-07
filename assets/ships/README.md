# 像素舰船贴图

这里放棋盘上的舰船图。横向、船头朝右、透明背景；竖放时页面会自动旋转 90°。
按每格 30px，推荐尺寸：航母 150×30、战列舰 120×30、巡洋舰/驱逐舰 90×30、潜艇 60×30。

## 现有文件

| 舰种 | 文件 | 尺寸 | HP |
| --- | --- | --- | --- |
| 航空母舰 | `carrier.svg` | 150×30 | 5 |
| 战列舰 | `battleship.svg` | 120×30 | 4 |
| 巡洋舰 | `cruiser.svg` | 90×30 | 3 |
| 潜艇 | `submarine.svg` | 60×30 | 2 |
| 驱逐舰 | `destroyer.svg` | 90×30 | 3 |
| 小鲨级（Cavalla / Harder） | `shark.png` | 60×30 | 1 |
| 白鱼级 | `whitefish.png` | 60×30 | 1 |
| 弗莱彻级 | `fletcher.png` | 90×30 | 2 |
| 克利夫兰级（未实装） | `cleveland.png` | 120×30 | 待定 |
| 巴尔的摩级（未实装） | `baltimore.png` | 120×30 | 待定 |

前 5 个是占位 SVG，可以直接覆盖同名文件替换。后 3 个是上色后的 PNG：
`shark.png` 目前由小鲨级的 USS Cavalla / USS Harder 共用，`whitefish.png` 是白鱼级，
`fletcher.png` 是弗莱彻级。

## 替换方法

- 保持文件名不变，直接覆盖同名文件即可。
- 如果换扩展名（例如 SVG → PNG），把 `style.css` 里对应
  `.ship-sprite[data-ship="..."]` 的 `background-image` 路径改掉。
- 打包时整个 `assets/ships/` 目录会一起上传，新增文件不用改别的地方。
