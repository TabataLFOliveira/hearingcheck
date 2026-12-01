import type { AnswerValue, Level } from "./types.js";

export const ANSWER_POINTS: Record<AnswerValue, number> = {
  sim: 4,
  as_vezes: 2,
  nao: 0,
};

export function scoreAnswers(answers: AnswerValue[]): number {
  if (answers.length !== 8 && answers.length !== 10) {
    throw new Error("A test needs 8 or 10 scored answers");
  }
  return answers.reduce((total, answer) => total + ANSWER_POINTS[answer], 0);
}

/** HHIE-S bands for 10 items (maximum 40) and the same proportions for 8 items (maximum 32). */
export function levelForScore(score: number, maximum = 40): Level {
  if (maximum === 32) {
    if (score >= 0 && score <= 6) return 1;
    if (score >= 8 && score <= 20) return 2;
    if (score >= 22 && score <= 32) return 3;
    throw new Error(`Score ${score} has no documented classification on the 32-point scale`);
  }
  if (maximum !== 40) {
    throw new Error(`Score maximum ${maximum} is not documented`);
  }
  if (score >= 0 && score <= 8) return 1;
  if (score >= 10 && score <= 24) return 2;
  if (score >= 26 && score <= 40) return 3;
  throw new Error(`Score ${score} has no documented classification`);
}
