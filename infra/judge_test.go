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

func TestTheJudgeRoleCannotWriteToTheTable(t *testing.T) {
	statements := runStack(t).granted(t, "judge-worker-role")
	for _, statement := range statements {
		for _, action := range stringList(statement.Action) {
			// IAM ignores case and expands wildcards, so allow only the exact read.
			service, _, _ := strings.Cut(action, ":")
			if (strings.EqualFold(service, "dynamodb") || strings.ContainsAny(service, "*?")) && action != "dynamodb:GetItem" {
				t.Errorf("the judge role is granted %s on %v", action, statement.Resource)
			}
		}
		if statement.Effect != "Allow" || statement.Action == nil {
			t.Errorf("statement %+v isn't a plain Allow, which this test can't judge", statement)
		}
	}
	if got := policyActions(statements, mockARN("table")); !slices.Equal(got, []string{"dynamodb:GetItem"}) {
		t.Errorf("table actions = %v, want only dynamodb:GetItem", got)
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
		// Evaluated as IAM would, so a wildcard action or resource counts too.
		var policy deployaccess.Document
		for _, statement := range mocks.granted(t, role.name) {
			policy.Statement = append(policy.Statement, deployaccess.Statement{Effect: statement.Effect, Action: stringList(statement.Action), Resource: stringList(statement.Resource)})
		}
		var got []string
		for _, action := range actions {
			if policy.Allows(deployaccess.Request{Action: action, Resource: mockARN("judge-queue")}) {
				got = append(got, action)
			}
		}
		if !slices.Equal(got, want[role.name]) {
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
