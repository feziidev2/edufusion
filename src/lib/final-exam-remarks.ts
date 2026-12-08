export const promotionRecommendations = ["Not Applicable", "Promote", "Retain", "Conditional"] as const;
export type FinalRemarkNotes = {
  overallProgress: string; promotionRecommendation: string; finalComment: string; internalNotes: string; marksheetRef: string;
};
export type PublishedFinalRemark = Omit<FinalRemarkNotes, "internalNotes">;
