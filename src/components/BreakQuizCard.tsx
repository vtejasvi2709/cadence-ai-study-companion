import { useState } from 'react';
import { Check, MessageSquare, X } from 'lucide-react';
import type { QuizData } from '../types/study';

interface BreakQuizCardProps {
  quiz: QuizData;
  onDiscussQuiz?: (prompt: string) => void;
}

export function BreakQuizCard({ quiz, onDiscussQuiz }: BreakQuizCardProps) {
  const [selected, setSelected] = useState<Record<number, number>>({});

  if (!quiz.questions || quiz.questions.length === 0) return null;

  const answeredCount = Object.keys(selected).length;
  const allAnswered = answeredCount === quiz.questions.length;
  const correctCount = quiz.questions.reduce((acc, q, idx) => {
    return acc + (selected[idx] === q.correctIndex ? 1 : 0);
  }, 0);

  const handleDiscuss = () => {
    if (!onDiscussQuiz) return;
    const summaryLines = quiz.questions.map((q, idx) => {
      const pickedIdx = selected[idx];
      const pickedText = q.options[pickedIdx] ?? 'Unanswered';
      const rightText = q.options[q.correctIndex] ?? '';
      const status = pickedIdx === q.correctIndex ? 'Correct' : `Incorrect (correct: ${rightText})`;
      return `Q${idx + 1}: "${q.question}" — My answer: "${pickedText}" (${status})`;
    });
    onDiscussQuiz(
      `Here are my answers to the break mini-quiz:\n${summaryLines.join('\n')}\nCan we briefly review anything I missed or go deeper on this?`
    );
  };

  return (
    <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Break Mini-Quiz
          </h4>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{quiz.intro}</p>
        </div>
        {answeredCount > 0 && (
          <span className="font-mono text-xs font-medium text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap shrink-0">
            {correctCount}/{quiz.questions.length} correct
          </span>
        )}
      </div>

      <div className="space-y-4">
        {quiz.questions.map((q, qIdx) => {
          const picked = selected[qIdx];
          const isAnswered = typeof picked === 'number';

          return (
            <div key={qIdx} className="space-y-2">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                {qIdx + 1}. {q.question}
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
                        'border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 font-medium';
                    } else if (isPicked && !isCorrect) {
                      btnStyle =
                        'border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/60 text-rose-900 dark:text-rose-200';
                    } else {
                      btnStyle =
                        'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 text-slate-400 dark:text-slate-500';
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
                      className={`flex items-center justify-between gap-2 text-left px-3 py-2 text-xs rounded-lg border transition-colors ${
                        isAnswered ? 'cursor-default' : 'cursor-pointer'
                      } ${btnStyle}`}
                    >
                      <span className="leading-snug">{opt}</span>
                      {isAnswered && isCorrect && (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      )}
                      {isAnswered && isPicked && !isCorrect && (
                        <X className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>

              {isAnswered && q.explanation && (
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed pt-1">
                  {q.explanation}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {allAnswered && onDiscussQuiz && (
        <div className="pt-1">
          <button
            type="button"
            onClick={handleDiscuss}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 rounded-lg hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Discuss answers with Cadence</span>
          </button>
        </div>
      )}
    </div>
  );
}
