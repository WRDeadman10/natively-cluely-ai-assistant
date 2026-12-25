import type { RegisterFeature } from '../localFeatures';
import { ANSWER_FORMATS, ANSWER_TONES, formatSkillName, readAnswerStyle, type AnswerStyle } from './index';

/** Settings > Interview > How answers are written. */
export const registerAnswerStyleIpc: RegisterFeature = (_appState, safeHandle) => {
    safeHandle('answer-style:get', async () => {
        try {
            let formatSkill: string | null = null;
            try {
                const { SkillsManager } = require('../SkillsManager') as typeof import('../SkillsManager');
                formatSkill = formatSkillName(SkillsManager.getInstance().getAlwaysOnPromptBlock());
            } catch { /* the note about a skill is optional */ }
            return { success: true, style: readAnswerStyle(), formatSkill };
        } catch (error) {
            console.warn('[AnswerStyle] could not read the settings:', (error as Error)?.message);
            return { success: false, error: 'not_read' };
        }
    });

    safeHandle('answer-style:set', async (_event, patch: unknown) => {
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { success: false, error: 'invalid_argument' };
        const entries = Object.entries(patch as Record<string, unknown>);
        const valid = entries.length > 0 && entries.every(([key, value]) => (
            key === 'answerFormat' ? (ANSWER_FORMATS as readonly unknown[]).includes(value)
                : key === 'answerTone' ? (ANSWER_TONES as readonly unknown[]).includes(value)
                    : key === 'starAnswers' && typeof value === 'boolean'));
        if (!valid) return { success: false, error: 'invalid_argument' };
        try {
            const { SettingsManager } = require('../SettingsManager') as typeof import('../SettingsManager');
            const settings = SettingsManager.getInstance();
            for (const [key, value] of entries) {
                if (!settings.set(key as keyof AnswerStyle, value as never)) return { success: false, error: 'not_saved' };
            }
            return { success: true, style: readAnswerStyle() };
        } catch (error) {
            console.warn('[AnswerStyle] could not save:', (error as Error)?.message);
            return { success: false, error: 'not_saved' };
        }
    });
};
