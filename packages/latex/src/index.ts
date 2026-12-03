export { latexCompletions } from "./completion/commands";
export type { LatexCompletion } from "./completion/commands";
export { parseLatexLog } from "./diagnostics/logParser";
export type { ParsedDiagnostics } from "./diagnostics/logParser";
export { parseOutline } from "./parser/outline";
export type { OutlineItem, OutlineKind } from "./parser/outline";
export { findRootCandidates, isRootDocument } from "./parser/rootDocument";
export type { LatexSourceFile } from "./parser/rootDocument";
export { parseVisualDocument, parseDocumentDetails, parseInline, parseVisualMedia, escapeLatex, endsWithActiveComment, replaceVisualRange, visualHeadingNumbers } from './parser/visualDocument';
export type { VisualDocument, VisualBlock, VisualBlockKind, VisualGraphic, VisualMedia, InlineNode, ParseInlineOptions, DocumentDetail } from './parser/visualDocument';
export {
  availableChoiceLayouts,
  buildNewExamQuestionTemplate,
  examHeadingCommands,
  examZeroArgPartCommands,
  getExamHeadingSpec,
  parseExamPreamble,
  parseExamQuestionBlock,
  switchExamChoiceLayout,
  toggleExamChoiceCorrect,
  visualExamNumbers
} from './parser/visualExam';
export type {
  DynamicChoiceSpec,
  DynamicInlineWrapperSpec,
  DynamicQuestionSpec,
  ExamBodyListItem,
  ExamBodySegment,
  ExamChoiceColumns,
  ExamChoiceGroup,
  ExamChoiceItem,
  ExamChoiceLayoutFamily,
  ExamChoiceStyle,
  ExamFigureMacroHint,
  ExamFigureRef,
  ExamLayoutOption,
  ExamPreambleInfo,
  ExamQuestionKind,
  ExamShortAnswer,
  ExamSolution,
  VisualExamQuestion
} from './parser/visualExam';
export { escapeListItemContent, setVisualStyle, setVisualList, insertVisualParagraph, splitVisualBlock, mergeVisualBlocks } from './parser/visualEdits';
export { canMoveVisualBlock, moveVisualBlock, planVisualMove, visualSections } from './parser/visualOrder';
export type { VisualDrop, VisualMove } from './parser/visualOrder';
export { parseSyncTeX, forwardSearch, inverseSearch, computeSourceLineSpans } from "./synctex/synctexParser";
export type { SyncTeXData, SyncTeXRecord, SyncTeXForwardResult, SyncTeXInverseResult, SyncTeXLineSpan, SyncTeXForwardOptions } from "./synctex/synctexParser";
export { validateLatexStructure } from "./validation/latexValidator";
export type { LatexValidationIssue, LatexValidationIssueKind, LatexValidationResult } from "./validation/latexValidator";
export { extractLatexReferences, findReferencesToPath, rewriteLatexReferences } from "./validation/referenceAnalyzer";
export type { LatexPathReference, LatexReference, LatexReferenceCommand } from "./validation/referenceAnalyzer";
export { computeUnifiedDiff, formatUnifiedDiff } from "./diff/unifiedDiff";
export type { UnifiedDiffOptions } from "./diff/unifiedDiff";
