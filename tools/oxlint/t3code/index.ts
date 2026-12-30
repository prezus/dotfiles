// Rules from T3 Code by Julius Marminge and contributors (MIT, see LICENSE), copied unchanged from
// https://github.com/pingdotgg/t3code/tree/221bd8d2073a2cd71b2506ea29a1d64ec1ffd074/oxlint-plugin-t3code
// To update: copy the same files from a newer commit and change the hash above.
import { eslintCompatPlugin } from "@oxlint/plugins";

import noInlineSchemaCompileRule from "./rules/no-inline-schema-compile.ts";
import noManualEffectRuntimeInTestsRule from "./rules/no-manual-effect-runtime-in-tests.ts";
import noPollingLoopInTestsRule from "./rules/no-polling-loop-in-tests.ts";
import noRealTimeWaitInTestsRule from "./rules/no-real-time-wait-in-tests.ts";
import noTestInLoopRule from "./rules/no-test-in-loop.ts";
import noTestTimeoutOrUnreasonedSkipRule from "./rules/no-test-timeout-or-unreasoned-skip.ts";
import noUnboundedRetryRule from "./rules/no-unbounded-retry.ts";
import noWallClockInTestsRule from "./rules/no-wall-clock-in-tests.ts";
import preferEffectFnRule from "./rules/prefer-effect-fn.ts";
import preferRedactedConfigRule from "./rules/prefer-redacted-config.ts";
import requireErrorCauseRule from "./rules/require-error-cause.ts";
import requireSuppressionReasonRule from "./rules/require-suppression-reason.ts";

export default eslintCompatPlugin({
	meta: { name: "t3code" },
	rules: {
		"no-inline-schema-compile": noInlineSchemaCompileRule,
		"no-manual-effect-runtime-in-tests": noManualEffectRuntimeInTestsRule,
		"no-polling-loop-in-tests": noPollingLoopInTestsRule,
		"no-real-time-wait-in-tests": noRealTimeWaitInTestsRule,
		"no-test-in-loop": noTestInLoopRule,
		"no-test-timeout-or-unreasoned-skip": noTestTimeoutOrUnreasonedSkipRule,
		"no-unbounded-retry": noUnboundedRetryRule,
		"no-wall-clock-in-tests": noWallClockInTestsRule,
		"prefer-effect-fn": preferEffectFnRule,
		"prefer-redacted-config": preferRedactedConfigRule,
		"require-error-cause": requireErrorCauseRule,
		"require-suppression-reason": requireSuppressionReasonRule,
	},
});
