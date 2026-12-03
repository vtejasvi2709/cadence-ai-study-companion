import { useState } from 'react';
import { BookOpen, Check, MessageSquare, RotateCcw, X } from 'lucide-react';
import type { QuizData } from '../types/study';

interface BreakQuizCardProps {
  quiz: QuizData;
  isBreakCheckIn?: boolean;
  onDiscussQuiz?: (prompt: string) => void;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E'];

export function BreakQuizCard({
  quiz,
  isBreakCheckIn = false,
  onDiscussQuiz,
}: BreakQuizCardProps) {
  const [selected, setSelected] = useState<Record<number, number>>({});

  if (!quiz.questions || quiz.questions.length === 0) return null;

  const totalQuestions = quiz.questions.length;
  const answeredCount = Object.keys(selected).length;
  const allAnswered = answeredCount === totalQuestions;
  const correctCount = quiz.questions.reduce((acc, q, idx) => {
    return acc + (selected[idx] === q.correctIndex ? 1 : 0);
  }, 0);

  const wrongQuestions = quiz.questions
    .map((q, idx) => ({ q, idx, pickedIdx: selected[idx] }))
    .filter(
      (item) =>
        typeof item.pickedIdx === 'number' && item.pickedIdx !== item.q.correctIndex
    );

  const handleRetry = () => {
    setSelected({});
  };

  const handleExplainMistakes = () => {
    if (!onDiscussQuiz || wrongQuestions.length === 0) return;
    const mistakeLines = wrongQuestions.map(({ q, idx, pickedIdx }) => {
      const pickedText = q.options[pickedIdx] ?? 'Unanswered';
      const rightText = q.options[q.correctIndex] ?? '';
      return `Q${idx + 1}: "${q.question}"\n- My answer: "${pickedText}"\n- Correct answer: "${rightText}"`;
    });
    onDiscussQuiz(
      `Can you explain my mistakes from this quiz and help me see why the correct answers work?\n\n${mistakeLines.join('\n\n')}`
    );
  };

  const handleDiscussAll = () => {
    if (!onDiscussQuiz) return;
    const summaryLines = quiz.questions.map((q, idx) => {
      const pickedIdx = selected[idx];
      const pickedText =
        typeof pickedIdx === 'number' ? q.options[pickedIdx] ?? 'Unanswered' : 'Unanswered';
      const rightText = q.options[q.correctIndex] ?? '';
      const status =
        typeof pickedIdx !== 'number'
          ? `Unanswered (correct: ${rightText})`
          : pickedIdx === q.correctIndex
            ? 'Correct'
            : `Incorrect (correct: ${rightText})`;
      return `Q${idx + 1}: "${q.question}" — My answer: "${pickedText}" (${status})`;
    });
    onDiscussQuiz(
      `Here are my results on the quiz (${correctCount}/${totalQuestions}):\n${summaryLines.join('\n')}\nCan we review these concepts or take them one step deeper?`
    );
  };

  const isMultiQuestionStudyQuiz = !isBreakCheckIn || totalQuestions > 2;

  return (
    <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 sm:gap-4">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {isMultiQuestionStudyQuiz ? 'Interactive Study Quiz' : 'Break Mini-Quiz'}
          </h4>
          {quiz.intro && (
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
              {quiz.intro}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 font-mono text-xs tabular-nums whitespace-nowrap shrink-0">
          <span className="font-semibold text-slate-800 dark:text-slate-200">
            Score: {correctCount}/{totalQuestions}
          </span>
          {answeredCount > 0 && answeredCount < totalQuestions && (
            <>
              <span className="text-slate-400" aria-hidden="true">
                ·
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                {answeredCount}/{totalQuestions} answered
              </span>
            </>
          )}
        </div>
      </div>

      <div className="space-y-4">
        {quiz.questions.map((q, qIdx) => {
          const picked = selected[qIdx];
          const isAnswered = typeof picked === 'number';
          const isQuestionCorrect = isAnswered && picked === q.correctIndex;

          return (
            <div key={qIdx} className="space-y-2.5">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug">
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 mr-1.5">
                  {qIdx + 1}.
                </span>
                {q.question}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {q.options.map((opt, oIdx) => {
                  const isPicked = picked === oIdx;
                  const isCorrect = oIdx === q.correctIndex;

                  let btnStyle =
                    'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-slate-300 dark:hover:border-slate-600';
                  if (isAnswered) {
                    if (isCorrect) {
                      btnStyle =
                        'border-emerald-400 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 font-medium';
                    } else if (isPicked && !isCorrect) {
                      btnStyle =
                        'border-rose-400 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/60 text-rose-900 dark:text-rose-200';
                    } else {
                      btnStyle =
                        'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-400 dark:text-slate-500';
                    }
                  }

                  return (
                    <button
                      key={oIdx}
                      type="button"
                      disabled={isAnswered}
                      onClick={() =>
                        setSelected((prev) => ({ ...prev, [qIdx]: oIdx }))
                      }
                      className={`flex items-center justify-between gap-2 text-left px-3 py-2.5 min-h-[40px] text-xs rounded-lg border transition-colors ${
                        isAnswered ? 'cursor-default' : 'cursor-pointer'
                      } ${btnStyle}`}
                    >
                      <span className="leading-snug flex items-start gap-2 min-w-0">
                        <span className="font-mono text-[11px] font-semibold opacity-70 shrink-0 mt-px">
                          {OPTION_LETTERS[oIdx] || oIdx + 1}.
                        </span>
                        <span className="break-words">{opt}</span>
                      </span>
                      {isAnswered && isCorrect && (
                        <Check
                          aria-label="Correct option"
                          className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                        />
                      )}
                      {isAnswered && isPicked && !isCorrect && (
                        <X
                          aria-label="Incorrect option"
                          className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0"
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {isAnswered && (
                <div
                  className={`rounded-lg px-3 py-2 text-xs leading-relaxed border ${
                    isQuestionCorrect
                      ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/70 text-emerald-950 dark:text-emerald-200'
                      : 'bg-rose-50/60 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/70 text-rose-950 dark:text-rose-200'
                  }`}
                >
                  <span className="font-semibold">
                    {isQuestionCorrect ? 'Correct: ' : 'Incorrect: '}
                  </span>
                  <span>
                    {q.explanation ||
                      `The correct answer is ${q.options[q.correctIndex] ?? ''}.`}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {answeredCount > 0 && (
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
            {allAnswered
              ? `Final Score: ${correctCount}/${totalQuestions}`
              : `Progress: ${answeredCount}/${totalQuestions}`}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Retry Quiz</span>
            </button>

            {onDiscussQuiz && wrongQuestions.length > 0 && (
              <button
                type="button"
                onClick={handleExplainMistakes}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-800 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-900/50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>
                  Explain Mistakes ({wrongQuestions.length})
                </span>
              </button>
            )}

            {onDiscussQuiz && allAnswered && wrongQuestions.length === 0 && (
              <button
                type="button"
                onClick={handleDiscussAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 rounded-lg hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Discuss with Cadence</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
