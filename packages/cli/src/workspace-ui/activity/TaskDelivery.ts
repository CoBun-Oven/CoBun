import type {
  WebUiMissionControlSnapshot,
  WebUiOutputSnapshot,
} from "../../workspace-protocol/Snapshots.js";

type DeliveryReview = {
  fileChanges?: { path: string }[];
  verification?: { success?: boolean }[];
  outputs?: WebUiOutputSnapshot;
};
type Destination = "changes" | "verification" | "artifacts" | "activity";

/** Session evidence, never inferred from model prose or treated as a per-turn success. */
export function taskDelivery(
  snapshot: Pick<WebUiMissionControlSnapshot, "task"> & { review?: DeliveryReview },
  uncertain: boolean,
  t: (en: string, zh: string, tw: string) => string,
) {
  const review = snapshot.review;
  const items: { destination: Destination; label: string; attention: boolean }[] = [];
  const files = new Set(review?.fileChanges?.map(f => f.path));
  const outputs = new Set(review?.outputs?.media?.map(m => m.path));
  for (const f of review?.outputs?.files ?? []) if (f.deliverable) outputs.add(f.path);
  const checks = review?.verification ?? [];
  const failed = checks.filter(check => check.success === false).length;
  if (uncertain || snapshot.task.outcome === "failed" || snapshot.task.outcome === "interrupted") {
    items.push({
      destination: "activity",
      label: t("Review activity", "查看活动", "查看活動"),
      attention: true,
    });
  }
  if (outputs.size)
    items.push({
      destination: "artifacts",
      label: t("Outputs", "产物", "產物") + " · " + outputs.size,
      attention: false,
    });
  if (files.size)
    items.push({
      destination: "changes",
      label: t("Changed files", "改动文件", "變更檔案") + " · " + files.size,
      attention: false,
    });
  if (checks.length) {
    const label = failed
      ? t("Failed checks", "验证失败", "驗證失敗")
      : checks.every(c => c.success === true)
      ? t("Passed checks", "验证通过", "驗證通過")
      : t("Check records", "验证记录", "驗證紀錄");
    items.push({
      destination: "verification",
      label: label + " · " + (failed || checks.length),
      attention: !!failed,
    });
  }
  return { items };
}
