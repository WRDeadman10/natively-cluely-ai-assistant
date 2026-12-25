import React from 'react';
import { InterviewBriefSettings } from './InterviewBriefSettings';
import { AnswerStyleSettings } from './AnswerStyleSettings';
import { AnswerBankSettings } from './AnswerBankSettings';
import { PracticeSettings } from './PracticeSettings';

/** Settings > Interview: everything the user prepares before a call, in the order they would do it. */
export const InterviewSettings: React.FC = () => (
    <div className="space-y-6">
        <InterviewBriefSettings />
        <AnswerStyleSettings />
        <AnswerBankSettings />
        <PracticeSettings />
    </div>
);
