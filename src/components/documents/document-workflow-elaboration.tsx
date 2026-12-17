"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, MessageCircleQuestion } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { answerDocumentWorkflowElaborationAction } from "@/app/(dashboard)/projects/[uuid]/documents/document-workflow-actions";
import type {
  WorkflowElaborationRoundView,
  WorkflowElaborationView,
  WorkflowRunView,
} from "./document-workflow-types";

const CUSTOM_CHOICE = "__custom__";

interface AnswerDraft {
  choice: string | null;
  customText: string;
}

interface DocumentWorkflowElaborationProps {
  runUuid: string;
  elaboration: WorkflowElaborationView;
  canEdit: boolean;
  onUpdated: (update: { run?: WorkflowRunView; elaboration?: WorkflowElaborationView }) => void;
}

export function DocumentWorkflowElaboration({
  runUuid,
  elaboration,
  canEdit,
  onUpdated,
}: DocumentWorkflowElaborationProps) {
  const t = useTranslations("documentWorkflow");
  const [rounds, setRounds] = useState(elaboration.rounds);

  useEffect(() => {
    setRounds(elaboration.rounds);
  }, [elaboration.rounds]);

  if (!elaboration.rounds || elaboration.rounds.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">{t("elaboration.noElaboration")}</p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5 font-medium">
          <MessageCircleQuestion className="h-3.5 w-3.5" />
          {t("elaboration.title")}
        </span>
        <span>
          {t("elaboration.answeredCounter", {
            answered: elaboration.summary.answeredQuestions,
            total: elaboration.summary.totalQuestions,
          })}
        </span>
      </div>
      <div className="space-y-3">
        {rounds.map((round) => (
          <RoundCard
            key={round.uuid}
            runUuid={runUuid}
            round={round}
            canEdit={canEdit}
            onSubmitted={(updatedElaboration, updatedRun) => {
              if (updatedElaboration) {
                setRounds(updatedElaboration.rounds);
              }
              onUpdated({ run: updatedRun, elaboration: updatedElaboration });
            }}
          />
        ))}
      </div>
    </div>
  );
}

function answerSummary(
  question: WorkflowElaborationRoundView["questions"][number],
): string | null {
  if (!question.answer) return null;
  if (question.answer.selectedOptionId) {
    const option = question.options.find((o) => o.id === question.answer?.selectedOptionId);
    return option?.label ?? question.answer.selectedOptionId;
  }
  return question.answer.customText;
}

function RoundCard({
  runUuid,
  round,
  canEdit,
  onSubmitted,
}: {
  runUuid: string;
  round: WorkflowElaborationRoundView;
  canEdit: boolean;
  onSubmitted: (
    elaboration?: WorkflowElaborationView,
    run?: WorkflowRunView,
  ) => void;
}) {
  const t = useTranslations("documentWorkflow");
  const isPending = round.status === "pending_answers";
  const editable = isPending && canEdit;
  const [drafts, setDrafts] = useState<Record<string, AnswerDraft>>(() => {
    const initial: Record<string, AnswerDraft> = {};
    for (const question of round.questions) {
      initial[question.questionId] = {
        choice: question.answer?.selectedOptionId
          ? question.answer.selectedOptionId
          : question.answer?.customText
            ? CUSTOM_CHOICE
            : question.options.length === 0
              ? CUSTOM_CHOICE
              : null,
        customText: question.answer?.customText ?? "",
      };
    }
    return initial;
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setDraft = (questionId: string, patch: Partial<AnswerDraft>) => {
    setDrafts((current) => ({
      ...current,
      [questionId]: {
        choice: current[questionId]?.choice ?? null,
        customText: current[questionId]?.customText ?? "",
        ...patch,
      },
    }));
  };

  const handleSubmit = async () => {
    const answers: Array<{
      questionId: string;
      selectedOptionId: string | null;
      customText: string | null;
    }> = [];
    for (const question of round.questions) {
      const draft = drafts[question.questionId];
      if (!draft?.choice) continue;
      if (draft.choice === CUSTOM_CHOICE) {
        const text = draft.customText.trim();
        if (!text) {
          if (question.required) {
            setError(t("elaboration.customAnswerRequired"));
            return;
          }
          continue;
        }
        answers.push({ questionId: question.questionId, selectedOptionId: null, customText: text });
      } else {
        answers.push({
          questionId: question.questionId,
          selectedOptionId: draft.choice,
          customText: null,
        });
      }
    }
    if (answers.length === 0) {
      setError(t("elaboration.answerAtLeastOne"));
      return;
    }
    setSubmitting(true);
    setError(null);
    const result = await answerDocumentWorkflowElaborationAction(runUuid, round.uuid, answers);
    setSubmitting(false);
    if (!result.success) {
      setError(result.error || t("elaboration.answerFailed"));
      return;
    }
    onSubmitted(
      result.elaboration as WorkflowElaborationView | undefined,
      result.run as WorkflowRunView | undefined,
    );
  };

  return (
    <Card className="border-border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">
          {t("elaboration.roundLabel", { number: round.roundNumber })}
        </span>
        <Badge
          className={
            isPending
              ? "border-0 bg-[#FFF3E0] text-[#E65100] dark:bg-[#3a2a12] dark:text-[#F0A050]"
              : "border-0 bg-[#E8F5E9] text-[#2E7D32] dark:bg-[#14281a] dark:text-[#5FD07E]"
          }
        >
          {isPending ? t("elaboration.pending") : t("elaboration.answered")}
        </Badge>
      </div>

      <div className="space-y-4">
        {round.questions.map((question, index) => {
          const draft = drafts[question.questionId] ?? { choice: null, customText: "" };
          const summary = answerSummary(question);
          if (!editable) {
            return (
              <div key={question.questionId} className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  {index + 1}. {question.text}
                  {question.required && <span className="ml-1 text-destructive">*</span>}
                </p>
                {summary ? (
                  <p className="rounded-lg bg-secondary px-3 py-2 text-sm text-foreground">{summary}</p>
                ) : (
                  <p className="text-xs italic text-muted-foreground">
                    {t("elaboration.unanswered")}
                  </p>
                )}
              </div>
            );
          }
          const radioValue =
            draft.choice === CUSTOM_CHOICE
              ? CUSTOM_CHOICE
              : draft.choice ?? "";
          return (
            <div key={question.questionId} className="space-y-2">
              <p className="text-sm font-medium text-foreground">
                {index + 1}. {question.text}
                {question.required && <span className="ml-1 text-destructive">*</span>}
              </p>
              <RadioGroup
                value={radioValue}
                onValueChange={(value) => {
                  setError(null);
                  if (value === CUSTOM_CHOICE) {
                    setDraft(question.questionId, { choice: CUSTOM_CHOICE });
                  } else {
                    setDraft(question.questionId, { choice: value, customText: "" });
                  }
                }}
                className="space-y-2"
              >
                {question.options.map((option) => (
                  <div key={option.id} className="flex items-start gap-2 rounded-lg border border-border p-2.5">
                    <RadioGroupItem
                      value={option.id}
                      id={`${round.uuid}-${question.questionId}-${option.id}`}
                      className="mt-0.5"
                    />
                    <div>
                      <Label
                        htmlFor={`${round.uuid}-${question.questionId}-${option.id}`}
                        className="cursor-pointer text-sm text-foreground"
                      >
                        {option.label}
                      </Label>
                      {option.description && (
                        <p className="mt-0.5 text-xs text-muted-foreground">{option.description}</p>
                      )}
                    </div>
                  </div>
                ))}
                <div className="flex items-start gap-2 rounded-lg border border-border p-2.5">
                  <RadioGroupItem
                    value={CUSTOM_CHOICE}
                    id={`${round.uuid}-${question.questionId}-custom`}
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Label
                      htmlFor={`${round.uuid}-${question.questionId}-custom`}
                      className="cursor-pointer text-sm text-foreground"
                    >
                      {t("elaboration.customOption")}
                    </Label>
                    {draft.choice === CUSTOM_CHOICE && (
                      <Input
                        value={draft.customText}
                        onChange={(e) => setDraft(question.questionId, { customText: e.target.value })}
                        placeholder={t("elaboration.customPlaceholder")}
                        aria-label={t("elaboration.customPlaceholder")}
                      />
                    )}
                  </div>
                </div>
              </RadioGroup>
            </div>
          );
        })}
      </div>

      {editable && (
        <div className="mt-4 space-y-2">
          {error && (
            <p role="alert" className="text-xs text-destructive">{error}</p>
          )}
          <Button
            onClick={handleSubmit}
            disabled={submitting}
            className="bg-primary text-white hover:bg-[#B56A42]"
          >
            {submitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t("elaboration.submitting")}
              </>
            ) : (
              t("elaboration.submit")
            )}
          </Button>
        </div>
      )}
      {isPending && !canEdit && (
        <p className="mt-3 text-xs text-muted-foreground">{t("elaboration.readOnly")}</p>
      )}
    </Card>
  );
}
