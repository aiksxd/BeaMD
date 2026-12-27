/**
 * BeaMD public entry point.
 * Exports the pure data layer (parse / serialize / transactions / history /
 * table ops / registry) plus the DOM block editor.
 */

export const VERSION = '0.2.0';

export { nextId, resetIds, mkBlock, cloneDoc, TEXT_BLOCK_TYPES } from './core/model.js';
export { parseInline, serializeInline, invalidateInline, inlinePlainText } from './core/inline-parser.js';
export { parseDoc, reparseBlock } from './core/block-parser.js';
export { serializeDoc, serializeBlock, serializeBlockContent, blockMd } from './core/serializer.js';
export { splitTableRow, isTableSep, alignFromSep, escapeTableCell, tableToMd, parseTableFromLines, tableToTSV, parseTSV } from './core/table-text.js';
export {
  updateBlock, setBlockType, insertBlock, removeBlockAt, removeBlock, moveBlock,
  normalizeSeparators, splitTextBlock, mergeWithPrevious, updateTable, updateMathBlock,
  updateExcalidrawScene, replaceDocFromMarkdown, findBlock, blockIndex,
} from './core/transaction.js';
export { createHistory, COALESCE_KINDS } from './core/history.js';
export {
  BLOCK_TYPE_LABELS, INPUT_RULES, matchInputRule, SLASH_COMMANDS, filterSlashCommands,
} from './core/registry.js';
export * as tableOps from './core/table-ops.js';

/* DOM layer */
export { createEditor } from './dom/editor.js';
export {
  esc, renderMathHTML, inlineToDOM, serializeInlineDOM, serializeFragment,
  visibleOffsetAt, visibleLength, setCaretVisibleOffset, isCaretAtStart, isCaretAtEnd,
  splitAtCaret, visibleLengthFromMd,
} from './dom/inline-view.js';
export { openPopupMenu, closePopup, getPopup } from './dom/overlay.js';