/**
 * 「用**明确路径**打开目录」的唯一出口（薄函数）。
 *
 * 与 `core/ps/common-use.ts` 的 `openDirectory()` **不是一件事**，别合并：
 *   - 这里 `openPath(path)` 吃路径，落到 vendor `Fs_openFolder`（只 `new Folder(path)` + `execute`），
 *     未保存文档也能开；
 *   - `openDirectory()` 无参，落到 vendor `cy_openDirectory`，它**先无条件读
 *     `app.activeDocument.path`**，未保存文档会弹「请先保存文件后使用」——那是官方对
 *     「打开当前文档目录」的预期，不是这里要修的东西。
 *
 * 名字故意不叫 `openDir`：与 `openDirectory` 只差三个字母、语义相反，下一个人必调错。
 *
 * 这里没有一行 jsx：函数体在 `jsx/vendor.jsx`，我们只往 `capabilities.ts` 加表行。
 */

import { callCapability } from './capability';
import { CAP } from './capabilities';
import type { Result } from '../../types/result';

export function openPath(path: string): Promise<Result<void>> {
  return callCapability(CAP.openPath, [path]);
}
