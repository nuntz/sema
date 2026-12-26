package main

import (
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/pulumi/pulumi-aws/sdk/v7/go/aws/cloudfront"
	awslambda "github.com/pulumi/pulumi-aws/sdk/v7/go/aws/lambda"
	"github.com/pulumi/pulumi/sdk/v3/go/common/resource"
	"github.com/pulumi/pulumi/sdk/v3/go/pulumi"
)

func TestRescoreErrorsAlarmMetric(t *testing.T) {
	actions := pulumi.Array{pulumi.String("arn:aws:sns:us-east-1:123456789012:alerts")}
	args := rescoreErrorsAlarmArgs(pulumi.String("sema-test-rescore"), actions)

	assertPulumiString(t, "namespace", args.Namespace, "AWS/Lambda")
	assertPulumiString(t, "metric name", args.MetricName, "Errors")
	assertPulumiString(t, "statistic", args.Statistic, "Sum")
	assertPulumiString(t, "comparison operator", args.ComparisonOperator, "GreaterThanOrEqualToThreshold")
	assertPulumiString(t, "missing data", args.TreatMissingData, "notBreaching")
	assertPulumiInt(t, "period", args.Period, 3600)
	assertPulumiInt(t, "evaluation periods", args.EvaluationPeriods, 1)
	dimensions := args.Dimensions.(pulumi.StringMap)
	if len(dimensions) != 1 || dimensions["FunctionName"] != pulumi.String("sema-test-rescore") {
		t.Fatalf("dimensions = %#v", dimensions)
	}
	if threshold, ok := args.Threshold.(pulumi.Float64); !ok || float64(threshold) != 1 {
		t.Fatalf("threshold = %#v, want 1", args.Threshold)
	}
	if got, ok := args.AlarmActions.(pulumi.Array); !ok || len(got) != 1 || got[0] != actions[0] {
		t.Fatalf("alarm actions = %#v, want %#v", args.AlarmActions, actions)
	}
}

func TestSchedulerSilentAlarmMetric(t *testing.T) {
	actions := pulumi.Array{pulumi.String("arn:aws:sns:us-east-1:123456789012:alerts")}
	args := schedulerSilentAlarmArgs(actions)

	assertPulumiString(t, "namespace", args.Namespace, "Sema")
	assertPulumiString(t, "metric name", args.MetricName, "FeedsEnqueued")
	assertPulumiString(t, "statistic", args.Statistic, "Sum")
	assertPulumiString(t, "comparison operator", args.ComparisonOperator, "LessThanThreshold")
	assertPulumiString(t, "missing data", args.TreatMissingData, "breaching")
	assertPulumiInt(t, "period", args.Period, 3600)
	assertPulumiInt(t, "evaluation periods", args.EvaluationPeriods, 4)
	assertPulumiInt(t, "datapoints to alarm", args.DatapointsToAlarm, 4)
	if threshold, ok := args.Threshold.(pulumi.Float64); !ok || float64(threshold) != 1 {
		t.Fatalf("threshold = %#v, want 1", args.Threshold)
	}
	if got, ok := args.AlarmActions.(pulumi.Array); !ok || len(got) != 1 || got[0] != actions[0] {
		t.Fatalf("alarm actions = %#v, want %#v", args.AlarmActions, actions)
	}
}

func TestStoryAssignmentFailedAlarmMetric(t *testing.T) {
	actions := pulumi.Array{pulumi.String("arn:aws:sns:us-east-1:123456789012:alerts")}
	args := storyAssignmentFailedAlarmArgs(actions)

	assertPulumiString(t, "namespace", args.Namespace, "Sema")
	assertPulumiString(t, "metric name", args.MetricName, "StoryAssignmentFailed")
	assertPulumiString(t, "statistic", args.Statistic, "Sum")
	assertPulumiString(t, "comparison operator", args.ComparisonOperator, "GreaterThanThreshold")
	assertPulumiString(t, "missing data", args.TreatMissingData, "notBreaching")
	assertPulumiInt(t, "period", args.Period, 900)
	assertPulumiInt(t, "evaluation periods", args.EvaluationPeriods, 1)
	if threshold, ok := args.Threshold.(pulumi.Float64); !ok || float64(threshold) != 20 {
		t.Fatalf("threshold = %#v, want 20", args.Threshold)
	}
	if args.Dimensions != nil {
		t.Fatalf("dimensions = %#v, want none", args.Dimensions)
	}
	if got, ok := args.AlarmActions.(pulumi.Array); !ok || len(got) != 1 || got[0] != actions[0] {
		t.Fatalf("alarm actions = %#v, want %#v", args.AlarmActions, actions)
	}
}

func TestConnectorsFailingAlarmMetric(t *testing.T) {
	actions := pulumi.Array{pulumi.String("arn:aws:sns:us-east-1:123456789012:alerts")}
	args := connectorsFailingAlarmArgs(actions)

	assertPulumiString(t, "namespace", args.Namespace, "Sema")
	assertPulumiString(t, "metric name", args.MetricName, "ConnectorsFailing")
	assertPulumiString(t, "statistic", args.Statistic, "Maximum")
	assertPulumiString(t, "comparison operator", args.ComparisonOperator, "GreaterThanOrEqualToThreshold")
	assertPulumiString(t, "missing data", args.TreatMissingData, "notBreaching")
	assertPulumiInt(t, "period", args.Period, 3600)
	assertPulumiInt(t, "evaluation periods", args.EvaluationPeriods, 1)
	if threshold, ok := args.Threshold.(pulumi.Float64); !ok || float64(threshold) != 1 {
		t.Fatalf("threshold = %#v, want 1", args.Threshold)
	}
	if args.Dimensions != nil {
		t.Fatalf("dimensions = %#v, want none", args.Dimensions)
	}
	if description, ok := args.AlarmDescription.(pulumi.String); !ok || !strings.Contains(string(description), "FailingConnectors") {
		t.Fatalf("alarm description = %#v, want it to name the FailingConnectors log field", args.AlarmDescription)
	}
	if got, ok := args.AlarmActions.(pulumi.Array); !ok || len(got) != 1 || got[0] != actions[0] {
		t.Fatalf("alarm actions = %#v, want %#v", args.AlarmActions, actions)
	}
	if got, ok := args.OkActions.(pulumi.Array); !ok || len(got) != 1 || got[0] != actions[0] {
		t.Fatalf("ok actions = %#v, want %#v", args.OkActions, actions)
	}
}

func TestWebCacheControl(t *testing.T) {
	tests := map[string]string{
		"index.html":           "no-cache",
		"sw.js":                "no-cache",
		"version.json":         "no-cache",
		"manifest.webmanifest": "public,max-age=300,must-revalidate",
		"icon-192.png":         "public,max-age=86400",
		"icon-512.png":         "public,max-age=86400",
		"apple-touch-icon.png": "public,max-age=86400",
		"sema-mark.svg":        "public,max-age=86400",
		"sema-mark-small.svg":  "public,max-age=86400",
		"favicon.ico":          "public,max-age=86400",
		"favicon.svg":          "public,max-age=86400",
		"favicon-32.png":       "public,max-age=86400",
		"favicon-16.png":       "public,max-age=86400",
		"assets/app-abc.js":    "public,max-age=31536000,immutable",
	}
	for path, want := range tests {
		if got := webCacheControl(path); got != want {
			t.Errorf("webCacheControl(%q) = %q, want %q", path, got, want)
		}
	}
}

func TestQueueEventSourceMappingCapsConcurrency(t *testing.T) {
	args := queueEventSourceMappingArgs(pulumi.String("queue"), pulumi.String("function"), 5)
	assertPulumiInt(t, "batch size", args.BatchSize, 5)
	scaling, ok := args.ScalingConfig.(*awslambda.EventSourceMappingScalingConfigArgs)
	if !ok {
		t.Fatalf("scaling config = %#v", args.ScalingConfig)
	}
	assertPulumiInt(t, "maximum concurrency", scaling.MaximumConcurrency, 10)
}

func TestBoundedIntPreservesExplicitZero(t *testing.T) {
	tests := []struct {
		raw     string
		want    int
		wantErr bool
	}{
		{raw: "", want: defaultImageSearchFloor},
		{raw: "0", want: 0},
		{raw: "100", want: 100},
		{raw: "101", wantErr: true},
		{raw: "nope", wantErr: true},
	}
	for _, test := range tests {
		got, err := boundedInt(test.raw, defaultImageSearchFloor, 0, 100)
		if (err != nil) != test.wantErr || (!test.wantErr && got != test.want) {
			t.Errorf("boundedInt(%q) = %d, %v; want %d, error %v", test.raw, got, err, test.want, test.wantErr)
		}
	}
}

func assertPulumiString(t *testing.T, name string, input pulumi.StringPtrInput, want string) {
	t.Helper()
	got, ok := input.(pulumi.String)
	if !ok || string(got) != want {
		t.Fatalf("%s = %#v, want %q", name, input, want)
	}
}

func assertPulumiInt(t *testing.T, name string, input pulumi.IntPtrInput, want int) {
	t.Helper()
	got, ok := input.(pulumi.Int)
	if !ok || int(got) != want {
		t.Fatalf("%s = %#v, want %d", name, input, want)
	}
}

func TestDashboardBodyStaysWithinMetricBudget(t *testing.T) {
	body, err := dashboardBody(dashboardResources{
		stack:  "dev",
		region: "us-east-1",
		functions: dashboardFunctions{
			scheduler: "sema-dev-scheduler", feedWorker: "sema-dev-feed-worker", itemWorker: "sema-dev-item-worker",
			api: "sema-dev-api", rescore: "sema-dev-rescore", vectorCleanup: "sema-dev-vector-cleanup",
			deliveryWorker: "sema-dev-delivery-worker", judgeWorker: "sema-dev-judge-worker",
		},
		feedsQueue: "feeds-queue", feedsDLQ: "feeds-dlq", itemsQueue: "items-queue", itemsDLQ: "items-dlq",
		deliveriesQueue: "deliveries-queue", deliveriesDLQ: "deliveries-dlq",
		judgeQueue: "judge-queue", judgeDLQ: "judge-dlq",
		table: "sema-dev", apiID: "abc123", distributionID: "E123456789",
		alarmArns: []string{"arn:1", "arn:2", "arn:3", "arn:4", "arn:5", "arn:6", "arn:7", "arn:8", "arn:rescore-errors", "arn:connectors-failing"},
	})
	if err != nil {
		t.Fatalf("dashboardBody: %v", err)
	}

	var dashboard struct {
		Widgets []struct {
			Type       string `json:"type"`
			Properties struct {
				Alarms  []string `json:"alarms"`
				Title   string   `json:"title"`
				Metrics [][]any  `json:"metrics"`
				Query   string   `json:"query"`
			} `json:"properties"`
		} `json:"widgets"`
	}
	if err := json.Unmarshal([]byte(body), &dashboard); err != nil {
		t.Fatalf("decode dashboard body: %v", err)
	}
	if len(dashboard.Widgets) == 0 {
		t.Fatal("dashboard has no widgets")
	}

	// Mirrors observability.ExtractedMetrics: the only Sema metric names that exist
	// as custom metrics. Anything else on the dashboard would chart an empty series.
	extracted := map[string]bool{
		"FeedsEnqueued": true, "SummariesGenerated": true, "StoryAssignmentFailed": true, "ItemsWritten": true, "ConnectorsFailing": true,
		"ExtractionFailed": true, "MediaFailed": true, "ItemWorkerDurationMs": true, "BedrockLatencyMs": true, "StoryCreated": true,
	}
	metrics := 0
	metricsByTitle := map[string][][]any{}
	queries := map[string]string{}
	for index, widget := range dashboard.Widgets {
		title := strings.TrimSpace(widget.Properties.Title)
		if title == "" {
			t.Errorf("widget %d has no title", index)
		}
		if title == "Alarms" && (len(widget.Properties.Alarms) != 10 || widget.Properties.Alarms[9] != "arn:connectors-failing") {
			t.Errorf("dashboard alarm set = %v", widget.Properties.Alarms)
		}
		metrics += len(widget.Properties.Metrics)
		metricsByTitle[title] = widget.Properties.Metrics
		for _, metric := range widget.Properties.Metrics {
			if len(metric) >= 2 && metric[0] == "Sema" && !extracted[metric[1].(string)] {
				t.Errorf("widget %q charts Sema/%v, which is not an extracted metric", title, metric[1])
			}
			if expression, ok := metric[0].(map[string]any); ok && strings.Contains(fmt.Sprint(expression["expression"]), "{Sema") {
				t.Errorf("widget %q searches Sema metrics: %v; dimensioned Sema metrics are no longer extracted", title, expression["expression"])
			}
		}
		if widget.Type == "log" {
			queries[title] = widget.Properties.Query
		}
	}
	if metrics >= 50 {
		t.Errorf("dashboard charts %d metrics, want fewer than 50", metrics)
	}
	if metrics != 49 {
		t.Errorf("dashboard charts %d metrics, want 49", metrics)
	}
	// Each reads one function's log group and names the fields it logs there.
	wantQueries := map[string]struct {
		function string
		contains []string
	}{
		"Failures by feed":           {"item-worker", []string{"by FeedID"}},
		"Items queued for the Judge": {"item-worker", []string{"sum(JudgeItemsEnqueued)", "sum(JudgeEnqueueFailed)", "pct(JudgeExtraWaitMs, 95)"}},
		"Items the Judge skipped":    {"judge-worker", []string{"sum(JudgeModeOff)", "sum(JudgeModeUnreadable)", "sum(JudgeItemGone)", "sum(JudgeItemNotLoose)", "sum(JudgeNoNearbyCluster)", "sum(JudgeCloseEnoughToJoin)"}},
		"Items the Judge judged": {"judge-worker", []string{
			"sum(JudgeItemsJudged)", "sum(JudgeQuestions)", "sum(JudgeItemsIncomplete)", "sum(JudgeAnswersUnreadable)", "sum(JudgeClustersSkipped)",
			"pct(JudgeAnswerMs, 95)", "sum(JudgeNewConnection)",
		}},
	}
	if len(queries) != len(wantQueries) {
		t.Errorf("dashboard log widgets = %v, want %d", queries, len(wantQueries))
	}
	for title, want := range wantQueries {
		if !strings.HasPrefix(queries[title], "SOURCE '/aws/lambda/sema-dev-"+want.function+"' | ") {
			t.Errorf("log widget %q query = %q, want the %s log group", title, queries[title], want.function)
		}
		for _, part := range want.contains {
			if !strings.Contains(queries[title], part) {
				t.Errorf("log widget %q query = %q, want %q", title, queries[title], part)
			}
		}
	}
	assertCharts(t, metricsByTitle, "Errors", "AWS/Lambda", "Errors", "FunctionName", "sema-dev-delivery-worker")
	assertCharts(t, metricsByTitle, "Lambda duration p95", "AWS/Lambda", "Duration", "FunctionName", "sema-dev-delivery-worker")
	assertCharts(t, metricsByTitle, "Queue depth", "AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", "deliveries-queue")
	assertCharts(t, metricsByTitle, "Oldest message age", "AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", "deliveries-queue")
	assertCharts(t, metricsByTitle, "Dead letters", "AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", "deliveries-dlq")
	pipeline := metricsByTitle["Pipeline"]
	if len(pipeline) != 3 || pipeline[1][1] != "ConnectorsFailing" {
		t.Fatalf("Pipeline metrics = %#v, want ConnectorsFailing in FeedsFailed's place", pipeline)
	}
	storyMetrics := metricsByTitle["Story assignment"]
	if len(storyMetrics) != 2 || storyMetrics[0][1] != "StoryCreated" || storyMetrics[1][1] != "StoryAssignmentFailed" {
		t.Fatalf("Story assignment metrics = %#v, want StoryCreated and StoryAssignmentFailed", storyMetrics)
	}
	foundTransactionConflict := false
	for _, metric := range metricsByTitle["DynamoDB errors"] {
		if len(metric) >= 4 && metric[0] == "AWS/DynamoDB" && metric[1] == "TransactionConflict" && metric[2] == "TableName" && metric[3] == "sema-dev" {
			foundTransactionConflict = true
			break
		}
	}
	if !foundTransactionConflict {
		t.Fatalf("DynamoDB errors metrics = %#v, want TransactionConflict", metricsByTitle["DynamoDB errors"])
	}
	t.Logf("dashboard charts %d metrics across %d widgets", metrics, len(dashboard.Widgets))
}

// assertCharts fails unless the titled widget charts namespace/name for the given dimension.
func assertCharts(t *testing.T, metricsByTitle map[string][][]any, title, namespace, name, dimension, value string) {
	t.Helper()
	for _, metric := range metricsByTitle[title] {
		if len(metric) >= 4 && metric[0] == namespace && metric[1] == name && metric[2] == dimension && metric[3] == value {
			return
		}
	}
	t.Errorf("widget %q metrics = %v, want %s/%s with %s=%s", title, metricsByTitle[title], namespace, name, dimension, value)
}

func TestOnlyItemsQueueHasBatchingWindow(t *testing.T) {
	items := itemQueueEventSourceMappingArgs(pulumi.String("items"), pulumi.String("worker"))
	assertPulumiInt(t, "items batch size", items.BatchSize, 2)
	assertPulumiInt(t, "items batching window", items.MaximumBatchingWindowInSeconds, 15)
	feeds := queueEventSourceMappingArgs(pulumi.String("feeds"), pulumi.String("worker"), 10)
	if feeds.MaximumBatchingWindowInSeconds != nil {
		t.Fatalf("feeds batching window = %#v, want unset", feeds.MaximumBatchingWindowInSeconds)
	}
	if itemQueueVisibilitySeconds <= itemWorkerTimeoutSeconds+itemBatchWindowSeconds {
		t.Fatal("items visibility must exceed Lambda timeout plus batching window")
	}
	responses, ok := items.FunctionResponseTypes.(pulumi.StringArray)
	if !ok || len(responses) != 1 || responses[0] != pulumi.String("ReportBatchItemFailures") {
		t.Fatalf("partial failure responses = %#v", items.FunctionResponseTypes)
	}
}

// These definitions intentionally use a small stats-only subset of Insights QL.
// Check every expression locally; service-side validation requires AWS access.
func TestOperationalQueriesParseNonEmpty(t *testing.T) {
	aggregate := regexp.MustCompile(`^(sum|avg|max|count_distinct)\([A-Za-z][A-Za-z0-9]*\) as [a-z][a-z0-9_]*$`)
	group := regexp.MustCompile(`^([A-Za-z][A-Za-z0-9_]*|bin\(1h\))$`)
	presence := regexp.MustCompile(`^filter ispresent\([A-Za-z][A-Za-z0-9]*\) \| `)
	seen := map[string]bool{}
	for _, entry := range operationalQueries {
		if entry.name == "" || seen[entry.name] || len(entry.functions) == 0 {
			t.Fatalf("invalid query entry: %#v", entry)
		}
		seen[entry.name] = true
		query := strings.TrimSpace(entry.query)
		if filter := presence.FindString(query); filter != "" {
			query = strings.TrimPrefix(query, filter)
		}
		query, ok := strings.CutPrefix(query, "stats ")
		if !ok {
			t.Fatalf("%s: missing stats command", entry.name)
		}
		expressions, groups, ok := strings.Cut(query, " by ")
		if !ok {
			t.Fatalf("%s: missing grouping", entry.name)
		}
		for _, expression := range strings.Split(expressions, ",") {
			if !aggregate.MatchString(strings.TrimSpace(expression)) {
				t.Errorf("%s: invalid aggregation %q", entry.name, expression)
			}
		}
		for _, field := range strings.Split(groups, ",") {
			if !group.MatchString(strings.TrimSpace(field)) {
				t.Errorf("%s: invalid grouping %q", entry.name, field)
			}
		}
	}
	for _, area := range []string{"fetch-outcomes", "items", "summaries", "vector-puts", "image-embeds", "stories", "rescore-volume", "centroid-drift", "feed-failures", "republished-by-link", "api", "sends", "items-latency"} {
		if !seen[area] {
			t.Errorf("missing query area %s", area)
		}
	}
}

// A repeat is skipped again on every fetch that still lists it, so skips alone
// can't tell one stubborn entry from a Feed that gives every entry one link.
func TestRepublishedByLinkQueryCountsSkipsAndEntriesPerFeed(t *testing.T) {
	const want = `filter ispresent(RepublishedByLink) | stats sum(RepublishedByLink) as skips, count_distinct(ItemID) as entries by FeedID`
	for _, entry := range operationalQueries {
		if entry.name == "republished-by-link" {
			if entry.query != want || !reflect.DeepEqual(entry.functions, []string{"feed-worker"}) {
				t.Fatalf("query = %#v", entry)
			}
			return
		}
	}
	t.Fatal("no republished-by-link query")
}

type queryMocks struct{ queries chan resource.PropertyMap }

func (m queryMocks) NewResource(args pulumi.MockResourceArgs) (string, resource.PropertyMap, error) {
	if args.TypeToken != "aws:cloudwatch/queryDefinition:QueryDefinition" {
		return "", nil, fmt.Errorf("unexpected resource: %s", args.TypeToken)
	}
	m.queries <- args.Inputs
	return args.Name + "-id", args.Inputs, nil
}

func (queryMocks) Call(args pulumi.MockCallArgs) (resource.PropertyMap, error) {
	return nil, fmt.Errorf("unexpected provider call: %s", args.Token)
}

func TestOperationalQueriesRegisterWithLogGroups(t *testing.T) {
	queries := make(chan resource.PropertyMap, len(operationalQueries))
	err := pulumi.RunErr(func(ctx *pulumi.Context) error {
		return createOperationalQueries(ctx, map[string]pulumi.StringInput{
			"feed-worker": pulumi.String("sema-test-feed-worker"),
			"item-worker": pulumi.String("sema-test-item-worker"),
			"api":         pulumi.String("sema-test-api"),
			"rescore":     pulumi.String("sema-test-rescore"),
		})
	}, pulumi.WithMocks("sema", "test", queryMocks{queries}))
	if err != nil {
		t.Fatal(err)
	}
	close(queries)
	seen := map[string]bool{}
	for props := range queries {
		var definition struct {
			Name   string   `json:"name"`
			Query  string   `json:"queryString"`
			Groups []string `json:"logGroupNames"`
		}
		raw, err := json.Marshal(props.Mappable())
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &definition); err != nil {
			t.Fatal(err)
		}
		for _, entry := range operationalQueries {
			if definition.Name != "sema-test/"+entry.name {
				continue
			}
			seen[entry.name] = true
			if definition.Query != entry.query || len(definition.Groups) != len(entry.functions) {
				t.Fatalf("unexpected definition: %#v", definition)
			}
			for index, function := range entry.functions {
				if definition.Groups[index] != "/aws/lambda/sema-test-"+function {
					t.Fatalf("wrong log group: %#v", definition)
				}
			}
		}
	}
	if len(seen) != len(operationalQueries) {
		t.Fatalf("registered %d queries, want %d", len(seen), len(operationalQueries))
	}
}

func TestWebContentTypeNamesEveryShippedFile(t *testing.T) {
	tests := map[string]string{
		"index.html":               "text/html; charset=utf-8",
		"sw.js":                    "text/javascript; charset=utf-8",
		"assets/index-abc.js":      "text/javascript; charset=utf-8",
		"assets/index-abc.css":     "text/css; charset=utf-8",
		"version.json":             "application/json",
		"manifest.webmanifest":     "application/manifest+json",
		"icon-192.png":             "image/png",
		"sema-mark.svg":            "image/svg+xml",
		"favicon.ico":              "image/vnd.microsoft.icon",
		"assets/unknown-extension": "application/octet-stream",
	}
	for path, want := range tests {
		if got := webContentType(path); got != want {
			t.Errorf("webContentType(%q) = %q, want %q", path, got, want)
		}
	}
}

func TestCDNOriginsFollowTheOrderCloudFrontReturns(t *testing.T) {
	// CloudFront returns origins sorted by ID, and the provider reads an empty
	// S3 origin config back as absent; declaring either otherwise makes every
	// preview propose a change.
	origins := cdnOrigins(pulumi.String("app.s3"), pulumi.String("content.s3"), pulumi.String("api.example"), pulumi.String("oac"))
	var ids []string
	for _, origin := range origins {
		args := origin.(*cloudfront.DistributionOriginArgs)
		ids = append(ids, string(args.OriginId.(pulumi.String)))
		if args.S3OriginConfig != nil {
			t.Errorf("origin %v declares s3OriginConfig, which the provider reads back as absent", args.OriginId)
		}
	}
	if got, want := strings.Join(ids, ","), "api,app,content"; got != want {
		t.Errorf("origin IDs = %s, want %s", got, want)
	}
}
