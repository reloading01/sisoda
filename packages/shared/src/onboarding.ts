import { z } from 'zod';

// Onboarding questions, the "Kanallar ve Roller" page (the same questions, answerable anytime) and
// the server guide. Ids are kept across saves so members' answers stay attached to their options.
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((text) => text || null)
    .nullable();

const onboardingOptionSchema = z
  .object({
    id: z.uuid().optional(),
    label: z.string().trim().min(1, { error: 'Cevabı yaz.' }).max(50, { error: 'Cevap en fazla 50 karakter olabilir.' }),
    description: optionalText(100),
    emoji: optionalText(16),
    roleIds: z.array(z.uuid()).max(10),
    channelIds: z.array(z.uuid()).max(20),
  })
  .refine((option) => option.roleIds.length + option.channelIds.length > 0, {
    error: 'Her cevap bir rol vermeli ya da bir kanal göstermeli.',
    path: ['roleIds'],
  });

const onboardingPromptSchema = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(1, { error: 'Soruyu yaz.' }).max(100, { error: 'Soru en fazla 100 karakter olabilir.' }),
  // Single choice: one answer at most.
  single: z.boolean(),
  required: z.boolean(),
  options: z.array(onboardingOptionSchema).min(1, { error: 'En az bir cevap ekle.' }).max(12),
});

const guideItemSchema = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(1, { error: 'Başlığı yaz.' }).max(60, { error: 'Başlık en fazla 60 karakter olabilir.' }),
  description: optionalText(100),
  channelId: z.uuid(),
});

export const serverGuideSchema = z.object({
  welcome: optionalText(300),
  // To-do steps: each opens its channel, which marks it done for the member.
  steps: z.array(guideItemSchema).max(5),
  resources: z.array(guideItemSchema).max(7),
});

export const onboardingSchema = z
  .object({
    enabled: z.boolean(),
    prompts: z.array(onboardingPromptSchema).max(10),
    guide: serverGuideSchema,
  })
  .refine((value) => !value.enabled || value.prompts.length > 0, {
    error: 'Açmak için en az bir soru ekle.',
    path: ['prompts'],
  });
export type OnboardingInput = z.input<typeof onboardingSchema>;

export const onboardingAnswerSchema = z.object({
  optionIds: z.array(z.uuid()).max(120),
  // Finishes onboarding; required questions must be answered then.
  complete: z.boolean().optional(),
});

export interface OnboardingOption {
  id: string;
  label: string;
  description: string | null;
  emoji: string | null;
  roleIds: string[];
  channelIds: string[];
}

export interface OnboardingPrompt {
  id: string;
  title: string;
  single: boolean;
  required: boolean;
  options: OnboardingOption[];
}

export interface GuideItem {
  id: string;
  title: string;
  description: string | null;
  channelId: string;
}

export interface ServerGuide {
  welcome: string | null;
  steps: GuideItem[];
  resources: GuideItem[];
}

export interface OnboardingConfig {
  prompts: OnboardingPrompt[];
  guide: ServerGuide;
}

export interface OnboardingResponse extends OnboardingConfig {
  enabled: boolean;
  // The viewer's own answers and finished guide steps.
  optionIds: string[];
  stepsDone: string[];
  completed: boolean;
}

export const hasGuide = (guide: ServerGuide) => !!guide.welcome || guide.steps.length > 0 || guide.resources.length > 0;
