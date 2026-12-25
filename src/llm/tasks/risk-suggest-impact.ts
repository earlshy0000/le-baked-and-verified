// risk.suggest-impact (04 §5.3, decisions A7, G1): suggested impact ratings for a human to review.
// Printed only: never written to features.yaml or any file, never used in a score or tier.
import { z } from 'zod';

export const task = 'risk.suggest-impact';
export const version = 'v1';

export const DIMENSIONS = [
  'revenue',
  'usersAffected',
  'dataIntegrity',
  'regulatory',
  'reputation',
] as const;
const rating = z.int().min(1).max(5);

export const schema = z.object({
  revenue: rating,
  usersAffected: rating,
  dataIntegrity: rating,
  regulatory: rating,
  reputation: rating,
  reasons: z.partialRecord(z.enum(DIMENSIONS), z.string().min(1).max(200)),
  questionsForClient: z.array(z.string().min(1).max(200)).max(5),
});
export type Suggestion = z.infer<typeof schema>;

export interface SuggestFacts {
  id: string;
  name: string;
  description: string | null;
  paths: string[];
}

// 03 §1.1, verbatim.
const SCALE = [
  'revenue: 1 = No revenue path, 3 = Indirect (upsell, retention), 5 = Direct money flow (checkout, payment, billing)',
  'usersAffected: 1 = Admin or rare path, 3 = A segment of users, 5 = Every user / the main journey',
  'dataIntegrity: 1 = Read-only, 3 = Writes non-critical data, 5 = Writes money, orders, identity or records',
  'regulatory: 1 = None, 3 = Internal policy, 5 = Legal or compliance exposure (privacy, financial, health)',
  'reputation: 1 = Invisible, 3 = Annoying, 5 = Public, social-media-visible failure',
];

export const system = [
  'You suggest impact ratings (integers 1-5) for one feature of an application, for a QA consultant to review with the client.',
  'Rate each dimension on this scale (2 and 4 are in between):',
  ...SCALE,
  'Base the ratings only on the feature name, description and paths given. When they do not tell you, pick 3 and ask the client.',
  'Give a short reason per dimension, and up to 5 questions the consultant should ask the client.',
  'Return JSON with: revenue, usersAffected, dataIntegrity, regulatory, reputation, reasons, questionsForClient.',
].join('\n');

export function buildUser(f: SuggestFacts): string {
  return [
    `Feature: ${f.name} (${f.id})`,
    `Description: ${f.description ?? 'none'}`,
    `Paths: ${f.paths.length === 0 ? 'none' : f.paths.join(', ')}`,
  ].join('\n');
}
