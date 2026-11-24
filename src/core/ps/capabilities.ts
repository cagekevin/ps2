/**
 * 本域（PS 能力）以此为准：`src/core/ps/capabilities.ts` 一行一个能力 + `core/ps/<域>.ts` 的薄函数。新增 jsx 只加表行，不写第二套通道 / 解析。
 *
 * 【新增一条 PS 能力，3 处必须同改 —— 改了这里就要回头看另外两处】
 *   ① jsx/main.jsx              写 function mm_<域>_<动作>
 *   ② core/ps/capabilities.ts   加一行（fn / gate / channel / timeout / parse / require，本文件）
 *   ③ core/ps/init.ts           名字登记进 CORE_FUNCS（官方函数进 VENDOR_FUNCS）
 * 漏 ③ ⇒ `npm run check` 红（`init.test` 对账「表 → 清单」）；
 * ② ③ 一起漏 ⇒ 探测不到这个名字，真机报的是 `EvalScript error.` 而不是
 * `PS_UNREADY + detail: fn:xxx`，排查方向会跑偏。
 * 删能力三处一起删，逐项清单见 `docs/JSX-通道与自写指南.md` §6.2.1。
 *
 * 【范本】PS 能力表（唯一事实）
 *
 * 一行一个能力：`fn` 是 jsx 函数名，`parse` 决定「返回什么形状 + 认不出时算不算失败」。
 * 新增 PS 能力照此结构：往 `CAP` 里加一行，再在 `core/ps/<域>.ts` 里包一层语义函数
 * （如 `setFontByNames`）；**不许**在能力函数里重写门 / 前置 / 调用 / 解析。
 *
 * 每个字段逐条写死，不接受「按通道取默认」：
 *   gate    core（`mm_*` 自有 jsx）/ vendor（`ys_ / zt_ / cy_` 官方副本）
 *   channel direct（原版 `jsx`）/ dispatch（原版 `jsxHistory*`）——按原版调用点选，不按前缀猜
 *   timeout 读 30s / 写 60s / 扫全机字体 300s
 *   parse   `./raw.ts` 的具名解析器；`lenientVoid` 是 UNVERIFIED 的历史妥协，收紧要单独一轮
 *
 * **parse 怎么选**（照这张表，别自己发明组合）：
 *   调度通道 → `dispatchAck`（判不了成败，守卫在 `capability.test`）
 *   直调 · 写 → `lenientVoid`；「没生效本身看不出来」的写用 `strictVoid`（唯一差别：宿主没回话算失败）
 *   直调 · 只认约定值、不解析结构 → `unwrapRaw`
 *   直调 · 读结构 → `strictData` / `strictPayload` / `sentinelJson` / `passthrough`（严格度递减）
 *
 * `require` 是执行器的**第一步**：先判「当前图层对不对」，不对就终止，一条 jsx 都不发。
 * 判定走 `./layer` 的 `requireLayerKind`（唯一出口），这里只引用它，不写图层类型映射。
 *
 * 文字属性类能力（`zt_*` 里改文字本身的那些）**一律**带 `requireTextLayer`。真机上这批函数在非文字图层上
 * 不报错、返回 `undefined`、什么都不做（2026-10-28 日志 `raw:"undefined"`），不判就是「提示成功但图层没变」。
 *
 * **例外：图层对齐那一批**（`zt_setBackrgoudAlign` / `zt_setHorizontalCenters` / `zt_verticalCenter` /
 * `zt_setUpDownAlign`）。它们在 vendor 里就是 `Layer_align(...)`，与图层类型无关；
 * 加文字前置 = 非文字图层上点它必失败（2026-11-04 用户实测）。判据看函数体，**不看 `zt_` 前缀**。
 */

import { LONG_TIMEOUT, READ_TIMEOUT, WRITE_TIMEOUT } from '../cep/bridge';
import { isRecord } from '../../types/guards';
import { MSG } from '../../types/messages';
import type { CapabilitySpec } from './capability';
/* `require*` 是本域的前置判断，给别的能力当 `spec.require` 用。
   `layer` 自己的两个查询（图层状态 / 选中数）**不进表** —— 它们是域内基础设施，
   进表会让 `layer` 反向依赖本文件（环）。详见 `layer.ts` 里那两个函数的注释。 */
import { requireLayerKind, requireSelection, requireShapeLayer, requireTextLayer } from './layer';
/* 批量文字的私有解析器：单独一个文件，**不能**从 `./text-batch` 引 —— 那个文件 import 本文件的
   `CAP`，反过来引就是运行时环（无自动闸，见 ADR-0007） */
import { createReportRaw, layersRaw, writeReportRaw } from './text-batch-raw';

/* type-only：`./template` 运行期 import 本文件的 `CAP`，这里只借类型，不产生运行时环 */
import type { AddedTemplate } from './template';

/** 「多选」类操作至少 2 个图层：位置对换 / 颜色互换 / 按间距分布都要成对才有意义 */
const requireTwoLayers = () => requireSelection({ min: 2 });
/** 分布类操作至少 3 个图层：与 vendor `Layer_getNumberOfCurrentLayer() < 3` 同义 */
const requireThreeLayers = () => requireSelection({ min: 3 });
/** 矢量化：只能作用于**恰好一个**图层（多选时不知道该转哪个） */
const requireOneLayer = () => requireSelection({ exact: 1 }, MSG.vectorize.needOne);
/**
 * 抠图：只能作用于像素图层。
 *
 * 组 / 智能对象 / 文字层导出的都是合成结果，抠完放回去会变成「一张带白底的图盖住原层」——
 * 那比直接报错更难查（`plan 21` §6）。不自动栅格化：那是改用户的图。
 */
const requirePixelLayer = () => requireLayerKind(['normal'], '像素图层');

/** 字体信息载荷：必须是对象且 `fonts` 非空，否则算读失败（没有字体项的信息没有意义） */
function fontsOf(data: unknown): Record<string, unknown> | null {
  if (!isRecord(data)) return null;
  const fonts = data.fonts;
  return Array.isArray(fonts) && fonts.length > 0 ? data : null;
}

/**
 * `ps_mbAddPsd` 的载荷：`{ id, name, ext, width, height, size, time, … }`，
 * 我们只认这五个（模板库要的就是它们），多出来的原版字段不取。
 *
 * 写法照 `fontsOf`：**只判结构、不判语义**（语义在 `domain` 判）；
 * 认不出返回 `null`，由 `strictPayload` 统一落 `PS_BAD_PAYLOAD` + 原文进 `detail`。
 */
function addedTemplateOf(data: unknown): AddedTemplate | null {
  if (!isRecord(data)) return null;

  const { id, name, ext, width, height } = data;
  if (typeof id !== 'string' || !id) return null;
  if (typeof name !== 'string' || !name) return null;
  if (typeof ext !== 'string' || !ext) return null;
  if (typeof width !== 'number' || !Number.isFinite(width)) return null;
  if (typeof height !== 'number' || !Number.isFinite(height)) return null;

  return { id, name, ext, width, height };
}
import {
  dispatchAck,
  exportPathRaw,
  lenientVoid,
  parseDataEnvelope,
  parseFontFamily,
  parseSystemFontList,
  passthrough,
  sentinelJson,
  strictData,
  strictPayload,
  strictVoid,
  unwrapRaw
} from './raw';
import { ocrExportRaw } from './ocr-raw';
import { replaceReportRaw, vecExportRaw } from './vectorize-raw';
/* DLSS 的私有解析器：同样单独文件，理由见 `dlss-raw.ts` 文件头 */
import { dlssExportRaw, dlssPlacedRaw } from './dlss-raw';
/* 抠图的私有解析器：导出载荷一份；结果导回共用 `dlssPlacedRaw`（同一形状不许两个校验） */
import { cutExportRaw } from './cut-raw';

/** `err === 1` 且宿主没给 `msg` 时的兜底文案（宿主一般会给，如「请选择文字图层」） */
export const FONT_UNAVAILABLE = '字体不可用（系统里可能没装这个字体）';

export const CAP = {
  /* ---------------- 字体：应用与系统字体列表 ---------------- */

  /**
   * 字体管理页点字体：系统字体直调，明文参数（不要 `encodeText`）。
   *
   * 解析用 `lenientVoid`：真机里 `ztgl_setFont` 成功回 `{"code":"OK"}`，
   * 认不出的结构一律原样转发、当成功 —— 宿主没给失败信号，我们不许自己编一个。
   */
  setFont: {
    fn: 'ztgl_setFont', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(FONT_UNAVAILABLE)
  },

  /** 应用样式库字体：参数要先 `encodeText`，解析与 `setFont` 同一套判据 */
  applyFont: {
    fn: 'ys_useFont', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(FONT_UNAVAILABLE)
  },

  /** 扫全机字体：300s（不能按「读」的 30s）；哨兵 / 数组的判定在 `parseSystemFontList` */
  systemFontList: {
    fn: 'ztgl_initSystemList', gate: 'vendor', channel: 'direct', timeout: LONG_TIMEOUT,
    parse: parseSystemFontList
  },

  /* ---------------- 文本属性：读 ---------------- */

  /** 属性快照：`err !== 0` 当失败，其余交 `data` 载荷 */
  textInfo: {
    fn: 'zt_getFontSimpleInfo', gate: 'vendor', channel: 'direct', timeout: READ_TIMEOUT,
    require: requireTextLayer, parse: strictData(MSG.coreOps.textNoAttrs)
  },

  /** 字体快选「加当前图层」：只拆 `data`，不判 err（原版不拦） */
  currentFontInfo: {
    fn: 'zt_getCurrentFontInfo', gate: 'vendor', channel: 'direct', timeout: READ_TIMEOUT,
    require: requireTextLayer, parse: parseFontFamily
  },

  /** 翻译的输入：条目里有混淆过的 `text`，同样只拆 `data` */
  currentText: {
    fn: 'zt_getCurrentText', gate: 'vendor', channel: 'direct', timeout: READ_TIMEOUT,
    require: requireTextLayer, parse: parseDataEnvelope
  },

  /** 取色：拉起系统取色器，返回值是 `{ rgb }`；取到的色只能写到文字图层上 */
  textColor: {
    fn: 'zt_setFontColor', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: parseDataEnvelope
  },

  /* ---------------- 文本属性：写（22 个，直调 60s + 前置 + 宽松解析） ----------------
     前置必须写在表里，不能靠调用方自觉：真机上这批写函数在非文字图层上**不报错、返回 `undefined`、
     什么都不做**（2026-10-28 日志 `raw:"undefined"`），`lenientVoid` 会把它当成功——
     界面提示成功、图层没变。执行器把前置放在第一步，不通过直接终止，一条 jsx 都不发。
     唯一例外是 `distributeByPitch`：它的对象是多个图层，前置是「≥3 选中」而不是「是文字图层」。 */

  /** 换字面：`err === 1` 不止字体缺失，原因取宿主 `msg` */
  setFontName: {
    fn: 'zt_setFontName', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.fontUnavailable)
  },

  /** 面板输入的字号，与层级字号是两条 jsx */
  setNumberSize: {
    fn: 'layer_font_setFontSize', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.fontSize)
  },

  /** 层级字号（层级面板点一下） */
  setHierarchySize: {
    fn: 'zt_setFontSize', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.fontSize)
  },

  setLeading: {
    fn: 'layer_font_setLeading', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.leading)
  },

  setTracking: {
    fn: 'zt_setFontWordSpacing', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.tracking)
  },

  setAllCaps: {
    fn: 'zt_setFontAllCaps', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.letterCase)
  },

  setFontVision: {
    fn: 'zt_setFontVision', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.visual)
  },

  /** 倾斜：jsx 侧原版拼写照抄（`zt_setFauxItali`），别改成 Italic */
  setFauxItalic: {
    fn: 'zt_setFauxItali', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.skew)
  },

  setFauxBold: {
    fn: 'zt_setFontAddBold', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.bold)
  },

  /** 段落对齐：属性面板 Ctrl+点击才走这条 */
  setJustified: {
    fn: 'zt_setFontJustified', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.paraAlign)
  },

  /** 点文本对齐：第二参数「不传」与「传 false」是两种调用，由调用方决定是否带上 */
  setTextAlignment: {
    fn: 'zt_setTextAlignment', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.textAlign)
  },

  /** 水平居中分布（`Layer_align(4)`）：**纯图层操作**，vendor 只判「选中 ≥3 个图层」 */
  setHorizontalCenters: {
    fn: 'zt_setHorizontalCenters', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireThreeLayers, parse: lenientVoid(MSG.coreOps.hCenterDistribute)
  },

  /** 垂直平均分布（`Layer_align(5)`）：同上，≥3 个选中图层 */
  setVerticalCenter: {
    fn: 'zt_verticalCenter', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireThreeLayers, parse: lenientVoid(MSG.coreOps.vAvgDistribute)
  },

  /**
   * 顶 / 中 / 底对齐（`Layer_align(n + 6)`）：**纯图层操作**。
   *
   * **故意不加前置**：vendor 的条件是「选中 ≥2 个图层 **或** 有选区」，
   * 而 `requireSelection` 只能表达「至少 N 个」—— 加 `min: 2` 会把「1 个图层 + 选区」
   * 这个合法用法误拦。让 jsx 自己判：它返回 `{"err":1,"msg":"请选择2个以上图层后使用"}`，
   * 走 `hostRejected` → `VALIDATION` + 宿主原话。
   */
  setUpDownAlign: {
    fn: 'zt_setUpDownAlign', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.coreOps.vAlign)
  },

  /**
   * 与背景对齐（`zt_setBackrgoudAlign`）：**纯图层操作，不许加文字前置**。
   *
   * vendor 实现是 `Selection_all()` + `Layer_align(1|3)`，多选时临时打组再拆 ——
   * 与图层类型无关，智能对象 / 像素层 / 形状都成立。
   * 原版调用点也没有文字判断（`app.v4.js:43104/43111` 直接发 jsx）。
   */
  setBackgroundAlign: {
    fn: 'zt_setBackrgoudAlign', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.coreOps.bgAlign)
  },

  /** 水平垂直居中：只服务第二入口，字体面板不放按钮 */
  alignHorizontal: {
    fn: 'zt_alignHorizontal', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.centerAlign)
  },

  /**
   * 按间距分布：4 个参数，第 3 个固定 `2`；与常用页同名函数是**两套参数**（§11.4 第 1 条）。
   * 前置是「≥3 选中图层」而不是文字图层——分布的对象是多个图层，不限于文字。
   */
  distributeByPitch: {
    fn: 'cy_distributedByPitch', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTwoLayers, parse: lenientVoid(MSG.coreOps.spacingDistribute)
  },

  /**
   * 拆分/合并：1 分行 / 2 分为单个 / 3 合并 / 4 合并为段落。
   *
   * 原版还有一步前置确认 `zt_changeTextBranchMerge`，真机一调就抛「没有这种元素」
   * （2026-10-28 日志）——它只是原版派发表的 key，不是可调函数，已从表和探测清单移除。
   */
  textBranchMerge: {
    fn: 'zt_textBranchMerge', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.splitMerge)
  },

  /** 生成按钮：参数是一个对象 `{ type, isLine, padding }` */
  createButton: {
    fn: 'zt_createButton', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.createButton)
  },

  /** 写回译文：`replace` 为真 = 覆盖原文 */
  setTranslateText: {
    fn: 'zt_setTranslateText', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireTextLayer, parse: lenientVoid(MSG.coreOps.writeBack)
  },

  /* ---------------- 批量文字（自写 jsx，`core` 门只能直调） ---------------- */

  /**
   * 读文字层：入参 `'all'` / `'selection'`。
   *
   * 不加 `require`：没选中就是空表，不是「图层不对」——前置判断会把空表变成红字。
   * 解析是本域私有的 `text-batch.layersRaw`（只服务这一个能力，不进 `raw.ts`）。
   */
  textReadAll: {
    fn: 'mm_text_readAll', gate: 'core', channel: 'direct', timeout: READ_TIMEOUT,
    parse: layersRaw
  },

  /** 批量写回：入参是 `[{ id, text }]`，一次调用一条历史 */
  textWriteAll: {
    fn: 'mm_text_writeAll', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: writeReportRaw
  },

  /** 新建 N 个文字层：字号序列由前端算好传进来 */
  textCreateAll: {
    fn: 'mm_text_createAll', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: createReportRaw
  },

  /* ---------------- OCR（自写 jsx，`core` 门只能直调） ---------------- */

  /**
   * 导出当前画布为 JPG：入参 `quality`（8 / 6 / 4），返回 `{ path, offset }`。
   * 体积上限由 `commands/ocr` 判（百度 4MB），这里不管。
   */
  ocrExport: {
    fn: 'mm_ocr_exportImage', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: ocrExportRaw
  },

  /**
   * 抹掉选区内容（内容识别填充），OCR 之后原位换字用。
   * 无选区 / 非像素层 jsx 直接返回 `'ok'`（不做任何事），所以这里不判前置。
   */
  ocrErase: {
    fn: 'mm_ocr_eraseOriginal', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: strictVoid(MSG.coreOps.eraseOriginal)
  },

  /* 建层不单列能力：OCR 走 `textCreateAll`（`mode: "absolute"` 那一支），与「批量文字」同一个入口 */

  /* ---------------- 矢量化（自写 jsx，`core` 门只能直调） ---------------- */

  /**
   * 导出选中图层为白底 PNG：`{ path, exportWidth, exportHeight, bounds }`。
   * 只导出图层本身（不是整份画布），长边不足 `VECTORIZE_TARGET_EDGE` 时先放大。
   * 选中不是恰好 1 个时 jsx 返回 `need-one`；空图层返回 `skipped`。
   */
  vecExport: {
    fn: 'mm_vec_exportLayer', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireOneLayer, parse: vecExportRaw
  },

  /** 用解析好的路径点建形状层并替换原图层：整次一条历史 */
  vecReplace: {
    fn: 'mm_vec_replaceWithPath', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requireOneLayer, parse: replaceReportRaw
  },

  /* ---------------- DLSS 神经渲染（自写 jsx，`core` 门只能直调） ---------------- */

  /**
   * 导出整个画幅的可见合成为 PNG（引擎输入）：`{ left:0, top:0, width, height, layerName }`。
   *
   * **不设选中前置**：超分作用于整个画幅，选中哪个图层、图层空不空都与结果无关。
   * 超 `maxPixels` 回 `'layer-too-big'`（显存上限），走约定值表。
   */
  dlssExport: {
    fn: 'mm_dlss_exportLayer', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: dlssExportRaw
  },

  /**
   * 结果 PNG 导回：尺寸与区域一致 → 原文档新层；放大档 → 另开文档（形状区分，不是失败）。
   * 不设前置：没打开文档时 jsx 回 `'no-doc'`（同 `ocrErase` 的判法）。
   */
  dlssFinish: {
    fn: 'mm_dlss_finishResult', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: dlssPlacedRaw
  },

  /* ---------------- 一键抠图（自写 jsx，`core` 门只能直调） ---------------- */

  /**
   * 当前图层导出为**透明** PNG（引擎输入）：`{ path, exportWidth, exportHeight, bounds }`。
   *
   * 前置要求像素图层：组 / 智能对象 / 文字层导出的是合成结果，抠出来放回去会变成
   * 「一张带白底的图盖在原层上」—— 那比报错更难查，所以拦在这里（`plan 21` §6）。
   * 形状与 `vecExport` 逐字段相同，解析器却各自一份：两者 `path` 的语义不同
   * （这里是原尺寸透明图，那里是放大后的白底图），共用一个函数就得再加参数。
   */
  cutExport: {
    fn: 'mm_cut_exportLayer', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: requirePixelLayer, parse: cutExportRaw
  },

  /**
   * 结果 PNG 放回当前文档：新图层 + 按 `left` / `top` 对齐（原层不动）。
   *
   * 与 `dlssFinish` 是同一个 jsx 函数、同一个解析器 —— 放置与对齐只有一份实现，
   * 两条业务各调各的（`plan 21` §9「结果贴回文档」）。
   * 不设前置：没打开文档时 jsx 回 `'no-doc'`。
   */
  placePngIntoDoc: {
    fn: 'mm_placePngIntoDoc', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: dlssPlacedRaw
  },

  /* ---------------- 常用页（§11.4：通道按原版调用点分，不按前缀猜） ---------------- */

  /** 放大 / 缩小：直调（原版 `jsx`），没选中图层由 jsx 自己返回约定值 */
  zoom: {
    fn: 'cy_zoom', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.coreOps.scale)
  },

  flip: {
    fn: 'cy_transformPosition', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '自由变换', parse: dispatchAck
  },

  /** 位置对换：两个图层互换位置，单选没有意义 */
  locationTrade: {
    fn: 'cy_locationTrade', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '位置对换', require: requireTwoLayers, parse: dispatchAck
  },

  /**
   * 元素替换：大写 L 照抄。
   *
   * 按「成对操作一律 ≥2」挂前置。**UNVERIFIED**：若真机证明它是「选中 1 个图层 + 外部元素
   * 替换」，这行会把正常操作挡掉——那时去掉 `require` 即可（一行）。
   * 不挂的后果更糟：单选时 PS 只回一句笼统的「请确认已选中图层」，用户明明选中了。
   */
  layerReplace: {
    fn: 'cy_LayerReplace', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '元素替换', require: requireTwoLayers, parse: dispatchAck
  },

  /** 图层颜色互换：两个图层互换颜色，单选没有意义 */
  exchangeLayerColor: {
    fn: 'cy_exchangeLayerColor', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '图层颜色互换', require: requireTwoLayers, parse: dispatchAck
  },

  /** 修正边缘模糊：派发 key 是拼错的 `cy_coorectBlur`，函数名是这个 */
  correctBlur: {
    fn: 'cy_correctRectangleBlur', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '修正边缘模糊', parse: dispatchAck
  },

  /** 填充线框互换：既是派发 key 也是函数名（`case 36` → `jsxHistory`） */
  swapWireframeFill: {
    fn: 'cy_swapWireframeFill', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '填充线框互换', parse: dispatchAck
  },

  /** 按间距分布：常用页形态是 3 个参数（`gap` 是字符串），与文本面板的 4 参形态不是同一条调用 */
  distribute: {
    fn: 'cy_distributedByPitch', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '按间距分布', require: requireTwoLayers, parse: dispatchAck
  },

  referenceWidth: {
    fn: 'cy_createSafeAreaGuide', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '生成安全区域参考线', parse: dispatchAck
  },

  /** 清除参考线：与切片同一个函数，参数 `1` */
  clearGuide: {
    fn: 'cy_guideFunction', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.coreOps.clearGuide)
  },

  /** 按参考线切片：同一个函数，参数 `2` */
  sliceByGuide: {
    fn: 'cy_guideFunction', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.coreOps.sliceByGuide)
  },

  /** 打开当前文件所在目录：**无参**，直调 */
  openDirectory: {
    fn: 'cy_openDirectory', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.coreOps.openFolder)
  },

  /* ---------------- 模板库：全部直调 vendor（原版面板那批函数），不写自有 jsx ---------------- */

  /**
   * 把当前选中图层存成一条模板：入参只有**一个目录**，vendor 自己在里面建 `<id>.info/`、
   * 写源文件与缩略图，并把条目的 `id / name / ext / width / height / size / time` 一起返回。
   *
   * 前置 `requireSelection(1)`：没选中就一条 jsx 都不发（发送只会拿回 `{err}`）。
   */
  templateAdd: {
    fn: 'ps_mbAddPsd', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    require: () => requireSelection({ min: 1 }),
    parse: strictPayload({
      whenFalse: MSG.template.noSelection,
      whenFailed: MSG.template.saveFailed,
      accept: addedTemplateOf
    })
  },

  /**
   * 重建缩略图：入参是**条目目录 + 文件名主干 + 扩展名**（原版 `mb_amendPreview` 的调用形状）。
   * 走 dispatch（原版 `jsxHistoryNoCheck`），历史组由调度器给。
   */
  templateThumb: {
    /* dispatch 通道一律 30s（`capability.test` 的守卫：长任务例外只许 `callAction`） */
    fn: 'mb_amendPreview', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    parse: dispatchAck
  },

  /**
   * 把模板贴进当前文档：入参是**一个** `encodeURIComponent(JSON.stringify(payload))` 字符串
   * （原版同理），`label` 会成为调度器的日志标签，同时也是 PS 历史面板里那一步的名字。
   */
  templateUse: {
    /* 同上：dispatch 只能读超时档。置入一个大 PSD 通常几秒，30s 是合理上限 */
    fn: 'mb_useTemplate', gate: 'vendor', channel: 'dispatch', label: '应用模板',
    timeout: READ_TIMEOUT, parse: dispatchAck
  },

  /** 把库里的源 PSD 当新文档打开（给用户改） */
  templateOpen: {
    fn: 'mb_openTemplatePsd', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.template.openFailed)
  },

  /**
   * 在系统文件管理器里打开**指定**目录（吃路径，未保存文档也能开）。
   *
   * 不是 `cy_openDirectory`：那个无参、且**先无条件读 `app.activeDocument.path`**，
   * 未保存文档必弹「请先保存文件后使用」——「打开当前文档目录」与「打开我算好的目录」是两件事。
   */
  openPath: {
    fn: 'Fs_openFolder', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.template.openDirFailed)
  },

  /** 让 jsx 弹选图对话框：返回结构未实测，raw 原样交出（按 JSON 解析会把裸路径判成 CORRUPT） */
  imagePath: {
    fn: 'cy_getImagePath', gate: 'vendor', channel: 'direct', timeout: READ_TIMEOUT,
    parse: passthrough
  },

  /**
   * 扫文件夹取 PSD 列表：jsx 自己弹选目录，**无参**。
   *
   * `sentinelJson` 而不是 `passthrough`：宿主给的数组到前端是 JSON **文本**
   * （`callJsx` 对非字符串返回一律 `JSON.stringify`，`bridge.ts:154`），`passthrough`
   * 会把文本原样交给 `domain.decodePsdList`，那边只认数组 ⇒ 批量导出列表必报
   * 「返回数据无法识别」（`TD-01-30`，与 `getActionList` 同一类）。顺带把「用户取消」
   * 的 `-1` 折成 `PS_REJECTED`，不再被当成数据坏。
   */
  psdList: {
    fn: 'cy_getPsdForFolder', gate: 'vendor', channel: 'direct', timeout: READ_TIMEOUT,
    parse: sentinelJson
  },

  /* ---------------- 常用页 v2：嵌入 / 智能对象 / 优化 / 变换 / 导出（plan 13 §1.2） ----------------
     通道逐条按原版调用点，不按前缀猜：`cy_insertionImage` 走 `jsxHistory`、
     `Layer_placedLayerRelinkToFile` 走 `jsx`，二者同为「嵌入」却是两条通道。

     超时：**调度通道一律 30s**（`capability.test.ts` 的硬规则）——调度器只把任务转发给宿主，
     耗时发生在 jsx 内部，把超时放宽不会让长任务更安全，只会让「点了没反应」多等几分钟。
     导出这类长任务因此也不放宽（plan 13 原来写的 120s 作废，见该文件 §11）。 */

  /** 嵌入图片：`path` 恒空 = 用 PS 里当前置入的图，参数由 commands 拼 */
  embedImage: {
    fn: 'cy_insertionImage', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '嵌入图片', parse: dispatchAck
  },

  /** 嵌入多图片：jsx 自己处理拖入的多图，无参 */
  embedMultipleImage: {
    fn: 'cy_embedMultipleImage', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '嵌入多图片', parse: dispatchAck
  },

  /** 导入多图片：参数 `[{ path, toLinkObject }]` */
  importMultipleImage: {
    fn: 'cy_importMultipleImage', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '导入多图片', parse: dispatchAck
  },

  /**
   * 转链接智能对象（改路径）：直调，参数 `[path]`。
   *
   * `strictVoid` 而不是 `lenientVoid`：这个函数「没生效」时界面什么都看不出来（拖入自动转链接
   * 就是），宽解析会把「宿主没给成功信号」当成成功，日志里一条都不留。
   */
  relinkPlacedLayer: {
    fn: 'Layer_placedLayerRelinkToFile', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: strictVoid(MSG.coreOps.relink)
  },

  toLinkSmartObject: {
    fn: 'cy_smartToLinkSmartObject', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '转链接智能对象', parse: dispatchAck
  },

  linkSmartObjectToSmartObject: {
    fn: 'cy_linkSmartObjectToSmartObject', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '转智能对象', parse: dispatchAck
  },

  /** 优化当前文档：参数是三个开关组成的一个对象 */
  optimizeDoc: {
    fn: 'cy_optimizeDoc', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '优化文档', parse: dispatchAck
  },

  /** 优化单个 PSD：直调，参数 `[option, file]`；跨文档的循环在 commands（§8 例外） */
  batchOptimizeDoc: {
    fn: 'cy_batchOptimizeDoc', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.coreOps.optimizeDoc)
  },

  /** 自定义变换：参数顺序由 `CustomTransformParams` 具名字段保证，见 `common-use.ts` */
  customBuildTransform: {
    fn: 'cy_customBuildTransform', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '自定义变换', parse: dispatchAck
  },

  /**
   * 导出落盘目录解析 + 逐级建目录（自写 jsx）。
   *
   * 为什么不让前端算：基目录按 `pathType` 取「桌面 / 当前文档目录」，
   * 前端拿不到文档路径（vendor 里也没有返回它的函数）。
   * 相对段（`名字` / `名字/PNG` / `PNG`）由 `domain` 拼好传进来。
   */
  docExportPath: {
    fn: 'mm_doc_exportPath', gate: 'core', channel: 'direct', timeout: READ_TIMEOUT,
    parse: exportPathRaw
  },

  /**
   * 导出当前图片：整块 `cyExport`。
   *
   * 超时用**读档 30s**（用户 2026-11-05 定，不为导出单独加档）：大图导出可能超过 30s，
   * 那时会先报超时、而 PS 还在导 —— 已知取舍，真机频繁撞上再加档。
   */
  exportImage: {
    fn: 'cy_ExportImage', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '导出图片', parse: dispatchAck
  },

  /** 导出一级 / 二级图层：同一个配置块，函数不同 */
  exportFirstLevelLayers: {
    fn: 'cy_BatchExportLayer', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '批量导出一级图片', parse: dispatchAck
  },

  exportSecondLevelLayers: {
    fn: 'cy_BatchExportSecondLayer', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '批量导出二级图片', parse: dispatchAck
  },

  /** 单个 PSD 导图：`Bacth` 是官方拼写，照抄 */
  exportPsdImage: {
    fn: 'cy_BacthExportPsdToImage', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '导出 PSD', parse: dispatchAck
  },

  /* ---------------- 动作页（05）：两条 jsx，通道不同 ---------------- */

  /**
   * 执行 PS 动作：官方走**调度**，参数是**整个 item**（`{group,name,alias?}`），
   * 官方历史名 `n` 是「动作-名」，这里静态写「动作」（`n` 只影响 PS 历史面板显示名）。
   *
   * 超时给 300s：批处理式动作可能跑几分钟。**这是调度通道唯一的超时例外**，
   * 白名单写在 `capability.test.ts` 里（`LONG_RUN_DISPATCH`），新增例外必须同时改那处。
   */
  callAction: {
    /* `longTask`：动作在 PS 侧可能跑几分钟，30s 会先报超时而 PS 还在执行（比多等更糟）。
       这个标记就是**例外本身** —— `capability.test` 断言「只有标了 longTask 的才许用 LONG_TIMEOUT，
       且全仓只有一个」，所以例外跟着能力走，不再在测试里维护第二份名字清单。 */
    longTask: true,
    fn: 'dz_callAction', gate: 'vendor', channel: 'dispatch', timeout: LONG_TIMEOUT,
    label: '动作', parse: dispatchAck
  },

  /**
   * 取 PS 动作面板的分组与动作：直调、无参。
   *
   * `sentinelJson` 而不是 `passthrough`：`callJsx` 对非字符串返回一律 `JSON.stringify`
   * （`bridge.ts:154`），宿主给的数组到这里是**文本**；`passthrough` 会把这段文本原样交给
   * `domain/action-library.mapPsActions`，那边只认数组 / `{info:[]}` ⇒ 落到 `CORRUPT`
   * 「文件无法识别」，弹窗永远打不开（2026-11-02 真机）。数组 / `{info:[]}` 两种包装仍由
   * `mapPsActions` 归一，这里只做「文本 → 值」。
   */
  getActionList: {
    fn: 'dz_getActionList', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: sentinelJson
  },

  /* ---------------- 常用页 v2：事件驱动（无 UI 按钮，由 watcher 触发） ---------------- */

  /** 智能填色：前景色方向 */
  smartFillColor: {
    fn: 'cy_smartFillColor', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '智能填充颜色', parse: dispatchAck
  },

  /** 智能填色：背景色方向（填边框色），与上一条是两个函数 */
  smartFillLineColor: {
    fn: 'cy_smartFillLineColor', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '智能填充边框颜色', parse: dispatchAck
  },

  /** 智能参考线：参数是 `singleRow` / `singleColumn` */
  smartReferenceLine: {
    fn: 'cy_smartReferenceLine', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '智能参考线', parse: dispatchAck
  },

  /* ---------------- 重命名页（06）：两条 jsx，都直调、都只发不读 ---------------- */

  /**
   * 批量重命名：`[表达式, 是否过滤子图层]`。
   *
   * **求值在 PS 侧**（`%n` / `###` 怎么展开由 jsx 决定），我们只拼串、只发不读。
   * 通道照参考实现走**直调**：官方派发表里它是 `jsxHistory` 那条（自由面板用），
   * 参考实现却直调，我们跟参考实现；真机若报「缺少必需值」，改这一行 `channel: 'dispatch'` 即可。
   *
   * 不写 `require`：它对**当前选中图层**操作，但「没选中时是 `-1`、抛错还是静默 no-op」未知，
   * 先不判；真机看到静默 no-op 再加（与文字属性那批同一判据）。
   */
  batchName: {
    fn: 'cmm_batchName', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.coreOps.batchName)
  },

  /** 图层颜色标记：`[0..7]`，0 = 清除。同样只发不读。 */
  setLayerColor: {
    fn: 'cmm_setLayerColor', gate: 'vendor', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: lenientVoid(MSG.coreOps.layerColor)
  },

  /* ---------------- 样式：颜色走自有 jsx（gate core），渐变 / 图层样式走调度 ---------------- */

  /**
   * 读当前图层字体属性（复制字体样式用）：`false` = 不是文字图层、`{err:1}` = 读失败。
   * `fonts` 为空也按读失败——没有字体项的「字体信息」没有意义。
   */
  fontInfo: {
    fn: 'ys_getFontInfo', gate: 'vendor', channel: 'direct', timeout: READ_TIMEOUT,
    parse: strictPayload({
      whenFalse: '当前图层不是文字图层',
      whenFailed: '读取字体属性失败',
      accept: fontsOf
    })
  },

  /**
   * 读当前图层的渐变定义：`false` = 图层没有渐变、`{err:1}` = 读失败。
   * `data` 是**不透明载荷**：官方 `app.v4.js:50768` 把它整份塞进 `gradient`，我们同样不挑字段；
   * 收窄发生在读回时的 `domain/gradientItem`。别在这里给 `data` 加字段校验。
   */
  gradientInfo: {
    fn: 'ys_getGradientInfo', gate: 'vendor', channel: 'direct', timeout: READ_TIMEOUT,
    parse: strictPayload({
      whenFalse: '当前图层没有可读取的渐变',
      whenFailed: '读取渐变失败',
      accept: (data) => (data === null || data === undefined ? null : data)
    })
  },

  /**
   * 应用颜色：单选、多选**同一个调用**，遍历选中图层在 vendor 内部完成。
   *
   * 参数是**扁平**颜色对象 + 顶层 `isFill`（不是库项），并走调度通道 ——
   * 与官方 `app.v4.js:17894-17900` 同一形状，「色板工具本地版」真机验过。
   */
  useStyleColor: {
    fn: 'ys_useStyleColor', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '智能填充颜色', parse: dispatchAck
  },

  /** 智能填充形状（ctrl + 点色块）：jsx 对非形状返回 `not-shape`，这里提前到第一步 */
  applyShapeFill: {
    fn: 'mm_style_applyShapeFill', gate: 'core', channel: 'direct', timeout: READ_TIMEOUT,
    require: requireShapeLayer, parse: unwrapRaw
  },

  /** 线框色（shift + 点色块）：只对形状有效，同样提前判 */
  applyBorderColor: {
    fn: 'mm_style_applyBorderColor', gate: 'core', channel: 'direct', timeout: READ_TIMEOUT,
    require: requireShapeLayer, parse: unwrapRaw
  },

  /** 取前景色：返回库项形状 `{ name, color: { hex, c, m, y, k } }`，解析出来就是载荷 */
  foregroundColor: {
    fn: 'mm_style_getForegroundColor', gate: 'core', channel: 'direct', timeout: READ_TIMEOUT,
    parse: sentinelJson
  },

  /**
   * 设应用前景色 + 背景色（随机配色按钮）：设的是应用级属性，**不作用于任何图层**，
   * 也不依赖文档，所以不带 `require`。
   * 解析用 `strictVoid` 而不是 `lenientVoid`：后者不认 jsx 返回的 `'ok'`（`raw.ts:248`）。
   */
  appColors: {
    fn: 'mm_style_setAppColors', gate: 'core', channel: 'direct', timeout: WRITE_TIMEOUT,
    parse: strictVoid(MSG.coreOps.appColors)
  },

  /** 应用渐变：原版传项里的 `gradient` 字段，走调度 */
  applyGradient: {
    fn: 'ys_useGradient', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '填充渐变色', parse: dispatchAck
  },

  /** 切 PS 工具（快速吸色用 `Tool_set('eyedropperTool')`）：直调，但在官方副本里 */
  setTool: {
    fn: 'Tool_set', gate: 'vendor', channel: 'direct', timeout: READ_TIMEOUT,
    parse: unwrapRaw
  },

  /** 应用图层样式：`{ ...项, groupId }`，走调度 */
  applyStyle: {
    fn: 'ps_ysBtnUseStyle', gate: 'vendor', channel: 'dispatch', timeout: READ_TIMEOUT,
    label: '应用样式', parse: dispatchAck
  }
} satisfies Record<string, CapabilitySpec<unknown>>;
