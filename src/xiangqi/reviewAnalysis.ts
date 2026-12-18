import { searchAnalysisMove } from './analysisEngine';
import { analyzeWith, analyzeLineWith } from './core/review';
export { defaultTrendTimeMs, validTrendTimeMs, type ReviewAnalysisMode, type ReviewAnalysisResult } from './core/review';

export const analyzeReviewPosition = analyzeWith.bind(null,searchAnalysisMove);
export const analyzeReviewLine = analyzeLineWith.bind(null,searchAnalysisMove);
