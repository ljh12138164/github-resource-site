import { z } from "zod";

export const repositoryInput = z.strictObject({
  owner: z.string().trim().min(1, "请输入作者或组织名")
    .max(39, "作者或组织名过长")
    .regex(/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i, "作者名只能包含字母、数字和中间的连字符"),
  name: z.string().trim().min(1, "请输入仓库名称")
    .max(100, "仓库名称过长")
    .regex(/^[a-z\d_.-]+$/i, "仓库名只能包含字母、数字、点、下划线和连字符")
    .refine((name) => name !== "." && name !== "..", "请输入有效的仓库名称"),
});
