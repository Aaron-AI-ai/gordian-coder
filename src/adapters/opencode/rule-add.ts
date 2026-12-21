/**
 * /f-rule-add wiring for the OpenCode plugin: one tool that checks a drafted
 * rule against examples and writes `.fico/rules/<name>.md`, and the command
 * that tells the model how to draft it.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import { prepareRule } from "../../core/rule-add";
import type { OpenCodeModule } from "./modules";

const z = tool.schema;

export const RULE_ADD_TOOL = "f_rule_add";
export const RULE_ADD_COMMAND_NAME = "f-rule-add";
export const RULE_ADD_COMMAND_DESCRIPTION = "Turn a repeated mistake into a project rule that is checked before every write";
export const RULE_ADD_COMMAND_TEMPLATE = `Turn a mistake into a project rule. The rule is checked before every edit or write and read by f-review.

The mistake: $ARGUMENTS

1. Find the real code that shows the mistake: in this conversation, or search the project. Do not invent it.
2. Draft the rule and call \`${RULE_ADD_TOOL}\`:
   - \`name\`: a short lowercase slug, e.g. \`no-system-out\`
   - \`text\`: the rule, one or two sentences, saying what to do instead
   - \`globs\`: the files it applies to, e.g. \`*.java\`; as narrow as the mistake allows
   - \`condition\`: one or more regexes that match the mistake in the NEW text of an edit. Aim for the exact
     shape, not a broad word; put each variant of the mistake in its own regex. No single quotes in a
     regex (write \\x27).
   - \`bad_examples\`: snippets of the mistake, copied from real code. Every one must be matched.
   - \`good_examples\`: correct code that looks similar. None may be matched.
3. If the tool refuses, it says why. Fix the draft and call it again. After three refusals, stop and tell
   the user what you tried.
4. When it says Saved, tell the user the file and what it will stop. A regex only sees the text being
   written, so say so if the mistake needs more context than that.`;

export function createRuleAddModule(input: PluginInput): OpenCodeModule {
  return {
    tools: {
      [RULE_ADD_TOOL]: tool({
        description:
          "Check a drafted project rule against examples and save it as .fico/rules/<name>.md. The regexes must match every bad example and no good example. Never overwrites an existing rule.",
        args: {
          name: z.string().describe("Lowercase slug, e.g. no-system-out. Becomes the file name."),
          text: z.string().describe("The rule the model must follow, shown whenever it is broken"),
          globs: z.array(z.string()).describe('Files the rule applies to, e.g. ["*.java"]'),
          condition: z.array(z.string()).describe("Regexes that match the mistake in the new text of an edit. One line each, no single quotes."),
          bad_examples: z.array(z.string()).describe("Real snippets that break the rule; each must be matched by a regex"),
          good_examples: z.array(z.string()).describe("Correct snippets; none may be matched"),
        },
        execute: async (args, ctx) => {
          const prepared = prepareRule(ctx.sessionID, input.directory, {
            name: args.name,
            text: args.text,
            globs: args.globs,
            conditions: args.condition,
            bad: args.bad_examples,
            good: args.good_examples,
          });
          if ("refusal" in prepared) return prepared.refusal;
          try {
            // A new file in the project is an edit: it gets the user's edit policy.
            // The user approves the exact file, not just its name.
            await ctx.ask({ permission: "edit", patterns: [prepared.rel], always: [], metadata: { filepath: prepared.rel, content: prepared.content } });
          } catch (e) {
            return `Not saved: permission to write ${prepared.rel} was denied (${(e as Error).message}).`;
          }
          return prepared.save();
        },
      }),
    },
    config: async (cfg) => {
      (cfg.command ??= {})[RULE_ADD_COMMAND_NAME] ??= {
        description: RULE_ADD_COMMAND_DESCRIPTION,
        template: RULE_ADD_COMMAND_TEMPLATE,
      };
    },
  };
}
