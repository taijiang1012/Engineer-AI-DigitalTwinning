import { femSheetToProject } from "../modeling/femSheet";
import { fem, type FemSheetData } from "../setup/connector";
import { resolveCardTitle, type ProjectCard } from "./projectCards";
import type { Project } from "./store";

export async function importCardSheet(
  card: ProjectCard,
  connector: { paired: boolean; key: string },
  en: boolean,
): Promise<Project> {
  if (!card.taskProjectId || !card.taskName) {
    throw new Error(en ? "Missing task metadata." : "缺少任务标识信息。");
  }
  let data: FemSheetData | undefined = card.live?.sheet;
  if (!data?.sheet) {
    if (!connector.paired || !connector.key) {
      throw new Error(en ? "Connect the local helper first." : "请先连接并配对本机助手。");
    }
    data = await fem.sheet(connector.key, card.taskName);
  }
  if (!data?.sheet) {
    throw new Error(en ? "Model sheet is not ready yet." : "模型信息表尚未生成，请稍后再试。");
  }
  const input = "openQuestions" in data
    ? data
    : {
        ...data,
        openQuestions: card.live?.snapshot?.questions.map(({ id, text }) => ({
          id,
          text: text.slice(0, 900),
        })),
      };
  return femSheetToProject(input, {
    name: resolveCardTitle(card, data),
    id: card.taskProjectId,
    lang: en ? "en" : "zh",
    goal: card.goal,
  });
}
