/**
 * 批量文字（新建 / 改字）的纯逻辑：一行 = 一层的转义、改动比对、新建字号。
 *
 * 是什么：`jsx/main.jsx` 三个 `mm_text_*` 的数据形状，以及全部不碰 PS 的计算。
 * 谁在用：`commands/text-batch`（编排）、`features/font-panel` 的弹窗（渲染）。
 * 禁止：不碰 PS、不碰 IO、不碰 React；**也不猜语义**（哪个层是标题由用户认，不由行号推）。
 *
 * 三条硬规则（都有单测钉住）：
 *   1. 层内换行一律用 `⏎`(U+23CE) 承载，层与层之间才是 `\n`。少了这条，段落层会被拆成多层，
 *      写回时把字写到别的层上 —— 这类错改不回来。
 *   2. 行数必须等于层数（逐行对应断了就不知道该写哪层），但**空行合法**：留空 = 不改。
 *   3. 只把真的改过的层交出去；没改的一个字节都不传，否则 PS 会把没动的层也重排一遍。
 */

import { decodeList } from '../types/decode-list';
import { isRecord } from '../types/guards';
import { MSG } from '../types/messages';
import { failWithDetail, ok, type Result } from '../types/result';

/** 层内换行的占位符。不用 `↵`(U+21B5)：两者字形接近，混用会出现「看着一样但比对不上」 */
export const LAYER_BREAK = '\u23CE';

/** 字号下限：字号再小 PS 里就看不见了，兜住（设置的正常值远高于它） */
export const MIN_SIZE = 6;

/**
 * 建文字层的默认字体：**Noto Sans SC Regular**（本机装的就是它）。
 *
 * 全仓只有这一个字体常量 —— 批量文字「新建」与 OCR 识别后落层都走它。
 * 原先还带 `mz` / `zz` 两个字段（照抄 `zt_setFontName` 的三参形状），但 jsx 只读
 * `font.hjm`，另两个从没有消费者 —— 没人读的字段不留。
 * 装不上时 jsx 会记进 `fontMissing`，不静默换成别的字体。
 */
export const DEFAULT_CREATE_FONT = {
  hjm: 'NotoSansSC-Regular'
} as const;

/** 新建文字的段落对齐：0 左 / 1 中 / 2 右。默认左，与官方智能排版的 `align=0` 一致 */
export const DEFAULT_CREATE_ALIGN = 0 as const;

/** 一个文字层的只读快照。`id` 是唯一身份，`name` 只用来让人认层 */
export interface TextLayerSnapshot {
  id: string;
  name: string;
  text: string;
  locked: boolean;
}

/** 写回的一条：只带真的改过的层 */
export interface Patch {
  id: string;
  text: string;
}

/** PS 的换行是 `\r`，统一成 `\n` 再谈别的 */
function normalize(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** 层列表 → 一个 textarea 的内容：层内换行变 `⏎`，层与层之间是 `\n` */
export function encodeLayers(layers: readonly TextLayerSnapshot[]): string {
  return layers.map((layer) => normalize(layer.text).split('\n').join(LAYER_BREAK)).join('\n');
}

/**
 * jsx 回来的 `layers` 数组 → 快照。
 *
 * 用 `reject` 而不是 `filter`：层与行**按下标一一对应**，跳一项就整份错位，
 * 那比整份读不出来更糟（`CONVENTIONS` §1.2 的判据）。
 */
export function decodeLayers(value: unknown): Result<TextLayerSnapshot[]> {
  const decoded = decodeList(value, layerOf, 'reject', 'layers');
  if (decoded.status === 'error') return decoded;
  return ok(decoded.value.items);
}

function layerOf(value: unknown, path: string): Result<TextLayerSnapshot> {
  if (!isRecord(value)) return failWithDetail('CORRUPT', MSG.corrupt, path);
  const { id, name, text, locked } = value;
  if (typeof id !== 'string' || !id) return failWithDetail('CORRUPT', MSG.corrupt, `${path}.id`);
  if (typeof name !== 'string') return failWithDetail('CORRUPT', MSG.corrupt, `${path}.name`);
  if (typeof text !== 'string') return failWithDetail('CORRUPT', MSG.corrupt, `${path}.text`);
  return ok({ id, name, text, locked: locked === true });
}

/**
 * textarea 的每一行 → 真实文本（`⏎` 还原成 `\n`）。
 *
 * 只有一种失败：行数与层数不等。**空行不是失败**（留空 = 不改），
 * 所以这里不再有「第 N 行是空的」这种校验。
 */
export function decodeDraft(draft: string, layerCount: number): Result<string[]> {
  const lines = draft === '' ? (layerCount === 1 ? [''] : []) : draft.split('\n');
  if (lines.length !== layerCount) {
    return failWithDetail(
      'VALIDATION',
      MSG.textBatch.lineCountMismatch,
      `lines:${lines.length} layers:${layerCount}`
    );
  }
  return ok(lines.map((line) => line.split(LAYER_BREAK).join('\n')));
}

/** 行 → 要写回的层：空行跳过、与原文相同的跳过，剩下的才是一条 patch */
export function buildPatches(
  layers: readonly TextLayerSnapshot[],
  draft: string
): Result<Patch[]> {
  const decoded = decodeDraft(draft, layers.length);
  if (decoded.status === 'error') return decoded;

  const patches: Patch[] = [];
  layers.forEach((layer, index) => {
    const line = decoded.value[index];
    if (line === undefined) return;
    if (line.trim() === '') return;
    if (line === normalize(layer.text)) return;
    patches.push({ id: layer.id, text: line });
  });
  return ok(patches);
}

/** 新建：每行一层，空行忽略（内容不做 trim —— 行首空格可能是用户要的） */
export function parseCreateLines(raw: string): string[] {
  return raw.split('\n').filter((line) => line.trim() !== '');
}

/**
 * 新建文字的字号：**整批同一个值**，与行数无关。
 *
 * 入参是字体面板层级第 1 档（读路径已归一成正常数字），这里只兜下限与一位小数；
 * 非数字/无穷按 0 处理落到下限，不拦流程——层建不出来比字号是 6 更糟。
 */
export function createSize(base: number): number {
  const safe = Number.isFinite(base) ? base : 0;
  return Math.max(MIN_SIZE, round1(safe));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
