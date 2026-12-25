package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/nuntz/sema/infra/deployaccess"
	"github.com/pulumi/pulumi/sdk/v3/go/common/resource"
)

// named returns the one resource of a type registered under name.
func (m *stackMocks) named(t *testing.T, typeToken, name string) registered {
	t.Helper()
	for _, entry := range m.of(typeToken) {
		if entry.name == name {
			return entry
		}
	}
	t.Fatalf("no %s named %s", typeToken, name)
	return registered{}
}

// granted returns every statement of every policy on role.
func (m *stackMocks) granted(t *testing.T, role string) []policyStatement {
	t.Helper()
	var statements []policyStatement
	for _, entry := range m.of("aws:iam/rolePolicy:RolePolicy") {
		if entry.inputs["role"].StringValue() != role+"-id" {
			continue
		}
		var policy struct {
			Statements []policyStatement `json:"Statement"`
		}
		if err := json.Unmarshal([]byte(entry.inputs["policy"].StringValue()), &policy); err != nil {
			t.Fatalf("%s: %v", entry.name, err)
		}
		statements = append(statements, policy.Statements...)
	}
	if len(statements) == 0 {
		t.Fatalf("%s has no policy", role)
	}
	return statements
}

func mockARN(name string) string { return "arn:aws:mock:us-east-1:" + mockAccount + ":" + name }

var tableReads = []string{"dynamodb:BatchGetItem", "dynamodb:GetItem"}

func TestTheJudgeRoleCannotWriteToTheTable(t *testing.T) {
	statements := runStack(t).granted(t, "judge-worker-role")
	for _, statement := range statements {
		for _, action := range stringList(statement.Action) {
			// IAM ignores case and expands wildcards, so allow only the exact reads.
			service, _, _ := strings.Cut(action, ":")
			if (strings.EqualFold(service, "dynamodb") || strings.ContainsAny(service, "*?")) && !slices.Contains(tableReads, action) {
				t.Errorf("the judge role is granted %s on %v", action, statement.Resource)
			}
		}
		if statement.Effect != "Allow" || statement.Action == nil {
			t.Errorf("statement %+v isn't a plain Allow, which this test can't judge", statement)
		}
	}
	if got := policyActions(statements, mockARN("table")); !slices.Equal(got, tableReads) {
		t.Errorf("table actions = %v, want only %v", got, tableReads)
	}
}

// allowed returns which of actions a role's policies allow on arn, evaluated
// as IAM would, so a wildcard action or resource counts too.
func (m *stackMocks) allowed(t *testing.T, role, arn string, actions ...string) []string {
	t.Helper()
	var policy deployaccess.Document
	for _, statement := range m.granted(t, role) {
		policy.Statement = append(policy.Statement, deployaccess.Statement{Effect: statement.Effect, Action: stringList(statement.Action), Resource: stringList(statement.Resource)})
	}
	var allowed []string
	for _, action := range actions {
		if policy.Allows(deployaccess.Request{Action: action, Resource: arn}) {
			allowed = append(allowed, action)
		}
	}
	return allowed
}

// verdictPath is where the judge step writes a record, as store.VerdictKey
// makes it. This module can't import that package.
const verdictPath = "verdicts/user/2026-12-23/item.json"

func TestOnlyTheJudgeStepTouchesTheVerdictLogAndItOnlyWrites(t *testing.T) {
	mocks := runStack(t)
	bucket := mockARN("content-bucket")
	actions := []string{"s3:DeleteObject", "s3:GetObject", "s3:GetObjectVersion", "s3:PutObject", "s3:PutObjectAcl"}
	for _, role := range mocks.of("aws:iam/role:Role") {
		var want []string
		if role.name == "judge-worker-role" {
			want = []string{"s3:PutObject"}
		}
		if got := mocks.allowed(t, role.name, bucket+"/"+verdictPath, actions...); !slices.Equal(got, want) {
			t.Errorf("%s actions on the Verdict log = %v, want %v", role.name, got, want)
		}
	}
	for _, elsewhere := range []string{bucket, bucket + "/archive/user/item/body.html", bucket + "/bodies/user/item.html", bucket + "/verdicts.json", mockARN("app-bucket") + "/index.html"} {
		if got := mocks.allowed(t, "judge-worker-role", elsewhere, append(actions, "s3:ListBucket")...); len(got) != 0 {
			t.Errorf("the judge role may %v on %s", got, elsewhere)
		}
	}
}

func TestTheJudgeStepSearchesOnlyTheTextIndex(t *testing.T) {
	mocks := runStack(t)
	index := "arn:aws:s3vectors:us-east-1:" + mockAccount + ":bucket/vectors/index/"
	actions := []string{"s3vectors:DeleteVectors", "s3vectors:GetVectors", "s3vectors:ListVectors", "s3vectors:PutVectors", "s3vectors:QueryVectors"}
	// A search with a metadata filter needs GetVectors too.
	if got := mocks.allowed(t, "judge-worker-role", index+"vector-index", actions...); !slices.Equal(got, []string{"s3vectors:GetVectors", "s3vectors:QueryVectors"}) {
		t.Errorf("text index actions = %v", got)
	}
	if got := mocks.allowed(t, "judge-worker-role", index+"image-vector-index", actions...); len(got) != 0 {
		t.Errorf("image index actions = %v, want none", got)
	}
	arrival := mocks.named(t, "aws:lambda/function:Function", "item-worker").inputs["environment"].ObjectValue()["variables"].ObjectValue()
	step := mocks.named(t, "aws:lambda/function:Function", "judge-worker").inputs["environment"].ObjectValue()["variables"].ObjectValue()
	for _, name := range []resource.PropertyKey{"VECTOR_BUCKET", "VECTOR_INDEX", "CONTENT_BUCKET", "STORY_SIMILARITY", "STORY_WINDOW_HOURS"} {
		if got := step[name]; !got.IsString() || got.StringValue() == "" || got.StringValue() != arrival[name].StringValue() {
			t.Errorf("judge worker's %s = %v, want arrival's %v", name, got, arrival[name])
		}
	}
}

func TestTheJudgeStepCallsOnlyItsModel(t *testing.T) {
	mocks := runStack(t)
	models := "arn:aws:bedrock:us-east-1::foundation-model/"
	actions := []string{"bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream", "bedrock:CreateModelInvocationJob"}
	// The model the replays used, frozen in #232; internal/judge names it too.
	if got := mocks.allowed(t, "judge-worker-role", models+"amazon.nova-lite-v1:0", actions...); !slices.Equal(got, actions[:1]) {
		t.Errorf("actions on the Judge's model = %v, want %v", got, actions[:1])
	}
	for _, other := range []string{
		models + "amazon.nova-micro-v1:0", models + "amazon.nova-lite-v2:0", models + "amazon.nova-lite-v1:0:300k", models + "amazon.titan-embed-text-v2:0",
		"arn:aws:bedrock:us-east-1:" + mockAccount + ":inference-profile/us.amazon.nova-lite-v1:0",
	} {
		if got := mocks.allowed(t, "judge-worker-role", other, actions...); len(got) != 0 {
			t.Errorf("the judge role may %v on %s", got, other)
		}
	}
}

func TestTheVerdictLogExpiresAndTheArchiveNever(t *testing.T) {
	rules := runStack(t).named(t, "aws:s3/bucketLifecycleConfigurationV2:BucketLifecycleConfigurationV2", "content-lifecycle").inputs["rules"].ArrayValue()
	days := map[string]float64{}
	for _, entry := range rules {
		rule := entry.ObjectValue()
		filter := rule["filter"]
		if !filter.IsObject() || !filter.ObjectValue()["prefix"].IsString() || filter.ObjectValue()["prefix"].StringValue() == "" {
			t.Errorf("rule %v has no prefix, so it covers the Archive", rule["id"])
			continue
		}
		prefix := filter.ObjectValue()["prefix"].StringValue()
		if strings.HasPrefix("archive/", prefix) || strings.HasPrefix(prefix, "archive/") {
			t.Errorf("rule %v expires %s, which the Archive is under", rule["id"], prefix)
		}
		if rule["status"].StringValue() == "Enabled" {
			days[prefix] = rule["expiration"].ObjectValue()["days"].NumberValue()
		}
	}
	if days["verdicts/"] != 14 {
		t.Errorf("expiry in days by prefix = %v, want 14 for verdicts/", days)
	}
}

func TestNoPublicPathServesTheVerdictLog(t *testing.T) {
	cdn := runStack(t).named(t, "aws:cloudfront/distribution:Distribution", "cdn").inputs
	content := map[string]bool{}
	for _, entry := range cdn["origins"].ArrayValue() {
		origin := entry.ObjectValue()
		if strings.HasPrefix(origin["domainName"].StringValue(), "content-bucket.") {
			content[origin["originId"].StringValue()] = true
		}
	}
	if len(content) == 0 {
		t.Fatal("no origin is the content bucket, so this test checks nothing")
	}
	if origin := cdn["defaultCacheBehavior"].ObjectValue()["targetOriginId"].StringValue(); content[origin] {
		t.Errorf("the default path serves the content bucket")
	}
	for _, entry := range cdn["orderedCacheBehaviors"].ArrayValue() {
		behavior := entry.ObjectValue()
		if !content[behavior["targetOriginId"].StringValue()] {
			continue
		}
		// CloudFront's path wildcards are IAM's: * for any run and ? for any one.
		pattern := deployaccess.Document{Statement: []deployaccess.Statement{{Effect: "Allow", Action: []string{"get"}, Resource: []string{behavior["pathPattern"].StringValue()}}}}
		if pattern.Allows(deployaccess.Request{Action: "get", Resource: "/" + verdictPath}) {
			t.Errorf("%s serves the Verdict log", behavior["pathPattern"].StringValue())
		}
	}
}

func TestOnlyArrivalSendsToTheJudgeQueueAndOnlyTheJudgeStepConsumesIt(t *testing.T) {
	mocks := runStack(t)
	actions := []string{"sqs:ChangeMessageVisibility", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:PurgeQueue", "sqs:ReceiveMessage", "sqs:SendMessage", "sqs:SetQueueAttributes"}
	want := map[string][]string{
		"item-worker-role":  {"sqs:SendMessage"},
		"judge-worker-role": {"sqs:ChangeMessageVisibility", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ReceiveMessage"},
	}
	for _, role := range mocks.of("aws:iam/role:Role") {
		if got := mocks.allowed(t, role.name, mockARN("judge-queue"), actions...); !slices.Equal(got, want[role.name]) {
			t.Errorf("%s actions on the judge queue = %v, want %v", role.name, got, want[role.name])
		}
	}
}

func TestTheJudgeStepTakesOneItemAtATimeAndAtMostTwoRun(t *testing.T) {
	mocks := runStack(t)
	mapping := mocks.named(t, "aws:lambda/eventSourceMapping:EventSourceMapping", "judge-events").inputs
	if got := mapping["eventSourceArn"].StringValue(); got != mockARN("judge-queue") {
		t.Errorf("source = %s", got)
	}
	if got := mapping["functionName"].StringValue(); !strings.HasSuffix(got, ":function:sema-test-judge-worker") {
		t.Errorf("function = %s", got)
	}
	if got := mapping["batchSize"].NumberValue(); got != 1 {
		t.Errorf("batch size = %v, want 1", got)
	}
	if got := mapping["scalingConfig"].ObjectValue()["maximumConcurrency"].NumberValue(); got != 2 {
		t.Errorf("maximum concurrency = %v, want 2", got)
	}
	if got := mapping["functionResponseTypes"].ArrayValue(); len(got) != 1 || got[0].StringValue() != "ReportBatchItemFailures" {
		t.Errorf("response types = %v", got)
	}
	timeout := mocks.named(t, "aws:lambda/function:Function", "judge-worker").inputs["timeout"].NumberValue()
	if visibility := mocks.named(t, "aws:sqs/queue:Queue", "judge-queue").inputs["visibilityTimeoutSeconds"].NumberValue(); visibility <= timeout {
		t.Errorf("messages reappear after %vs, within the function's %vs", visibility, timeout)
	}
}

func TestJudgeMessagesReachAnAlarmedDeadLetterQueueAfterThreeTries(t *testing.T) {
	mocks := runStack(t)
	var redrive struct {
		Target string `json:"deadLetterTargetArn"`
		Tries  int    `json:"maxReceiveCount"`
	}
	if err := json.Unmarshal([]byte(mocks.named(t, "aws:sqs/queue:Queue", "judge-queue").inputs["redrivePolicy"].StringValue()), &redrive); err != nil {
		t.Fatal(err)
	}
	if redrive.Target != mockARN("judge-dlq") || redrive.Tries != 3 {
		t.Errorf("redrive = %+v, want judge-dlq after 3 tries", redrive)
	}
	alarm := mocks.named(t, "aws:cloudwatch/metricAlarm:MetricAlarm", "judge-dlq-alarm").inputs
	if got := alarm["dimensions"].ObjectValue()["QueueName"].StringValue(); got != "judge-dlq" {
		t.Errorf("alarm watches %s", got)
	}
	if alarm["metricName"].StringValue() != "ApproximateNumberOfMessagesVisible" || alarm["comparisonOperator"].StringValue() != "GreaterThanThreshold" || alarm["threshold"].NumberValue() != 0 {
		t.Errorf("alarm = %v, want any visible message to raise it", alarm)
	}
	if actions := alarm["alarmActions"].ArrayValue(); len(actions) != 1 {
		t.Errorf("alarm actions = %v", actions)
	}
}

func TestArrivalKnowsTheJudgeQueueAndTheDeployTurnsNothingOn(t *testing.T) {
	mocks := runStack(t)
	variables := func(function string) resource.PropertyMap {
		return mocks.named(t, "aws:lambda/function:Function", function).inputs["environment"].ObjectValue()["variables"].ObjectValue()
	}
	if got, want := variables("item-worker")["JUDGE_QUEUE_URL"], "https://sqs.us-east-1.amazonaws.com/"+mockAccount+"/judge-queue"; !got.IsString() || got.StringValue() != want {
		t.Errorf("item worker's JUDGE_QUEUE_URL = %v, want %s", got, want)
	}
	if got := variables("judge-worker")["TABLE_NAME"]; !got.IsString() || got.StringValue() != "sema-test" {
		t.Errorf("judge worker's TABLE_NAME = %v", got)
	}
	if rows := mocks.of("aws:dynamodb/tableItem:TableItem"); len(rows) != 0 {
		t.Errorf("the deploy writes table rows: %v", rows)
	}
}
