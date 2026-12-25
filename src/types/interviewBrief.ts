// The interview brief and answer style as the renderer sees them, shared by
// electron/preload.ts and electron.d.ts. Main owns the rules:
// electron/services/interviewBrief/briefCore.ts and electron/services/answerStyle.

export interface InterviewBriefEntry {
  id: string;
  label: string;
  company: string;
  role: string;
  jobDescription: string;
  resumeFacts: string;
  instructions: string;
}

export type InterviewBriefField = Exclude<keyof InterviewBriefEntry, 'id'>;

export interface InterviewBriefList {
  success: boolean;
  error?: string;
  briefs: InterviewBriefEntry[];
  activeId: string | null;
  limits: Record<InterviewBriefField, number>;
  maxBriefs: number;
  /** A "Use in every answer" skill that already seems to hold the user's background. */
  resumeSkill: string | null;
}

export interface InterviewBriefResult {
  success: boolean;
  error?: string;
  field?: InterviewBriefField;
  brief?: InterviewBriefEntry;
  activeId?: string | null;
}

export interface AnswerStyleChoice {
  answerFormat: 'off' | 'bullets' | 'script' | 'bullets-script';
  answerTone: 'off' | 'formal' | 'casual' | 'simple';
  starAnswers: boolean;
}
