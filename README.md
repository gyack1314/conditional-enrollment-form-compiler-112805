# 分支报名表的证据编译与草稿续填

用 Node.js 实现的可生成、可解释的表单语言，面向社区活动报名的分支问答、证据收集、评分与跨版本续填。

## 资料约定

- enum 表示须从实际提供的有限选项选一个；录入方式（way）是答案事实的一部分
- `required` 字段在可问时必须填写；证据里的 `way` 为收集方式
- `resume` 使用声明版本判断字段能否沿用
- `inputs/forms/` 保存初版、修订与循环依赖样本
- `inputs/requests.json` 为基础脚本，`inputs/requests.full.json` 增加入口拒绝与多草稿联调

## 目录

- `src/dsl/`：词法、语法、布尔逻辑（DNF/蕴含）、修订合并
- `src/compiler/`：语义编译器与表单窗口注册中心
- `src/engine/`：求值引擎、草稿迁移、提交台账、场景运行器
- `src/cli/`：编译与联调命令行
- `docs/language.md`：表单语言指南
- `docs/architecture.md`：架构与处置模型

## 本地运行

使用 Node.js 22，无需安装依赖。

```sh
# 查看资料清单及文件字节数
node inspect-inputs.mjs

# 编译表单，打印工件 JSON（含 artifactHash）
npm run compile

# 编译并写入工件目录
node src/cli/compile.mjs inputs/forms dist

# 运行完整联调场景：续填、入口能力判定、代录拒绝/切换、提交、追溯
npm run scenario

# 全部测试（43 个）
npm test
```

## 编译器保证

- 路径引用的答案必须在该路径已可输入且可用
- 循环依赖直接拒绝，不靠页面样本碰巧为空掩盖
- 隐藏字段不能影响评分，除非工作规则用 `visible` 显式允许
- 接待端与自助端共用同一份工件与求值逻辑，同证据同结果
- 草稿仅在前置条件、字段适用范围、收集过程都保真时可直接待提交
- 每次提交固化版本、路径、有效证据与哈希，支持从结果回溯
