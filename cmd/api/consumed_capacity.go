package main

import (
	"context"
	"strconv"
	"sync"

	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/smithy-go/middleware"
)

type consumedCapacityKey struct{}

// consumedCapacity totals the read and write units one request's DynamoDB
// calls consumed. Calls may run concurrently, so it is locked.
type consumedCapacity struct {
	mu          sync.Mutex
	read, write float64
}

// withConsumedCapacity gives a request somewhere to total its DynamoDB units;
// handle emits them on the request's event as ReadUnits and WriteUnits.
func withConsumedCapacity(ctx context.Context) (context.Context, *consumedCapacity) {
	capacity := &consumedCapacity{}
	return context.WithValue(ctx, consumedCapacityKey{}, capacity), capacity
}

// eventValues renders the totals as Logs Insights fields. A request that made no
// DynamoDB call reports 0 for both, so the fields are always present.
func (c *consumedCapacity) eventValues() (read, write string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return strconv.FormatFloat(c.read, 'f', -1, 64), strconv.FormatFloat(c.write, 'f', -1, 64)
}

func (c *consumedCapacity) add(read, write float64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.read += read
	c.write += write
}

// measureConsumedCapacity is a DynamoDB client option. Within a request
// (withConsumedCapacity), it asks every operation for its total consumed
// capacity and adds what DynamoDB reports to the request's totals, so every
// route is measured, and strongly and eventually consistent reads are priced
// as DynamoDB charged them. A failed call reports no capacity, so a rejected
// conditional write, which DynamoDB still charges, is not counted.
func measureConsumedCapacity(options *dynamodb.Options) {
	options.APIOptions = append(options.APIOptions, func(stack *middleware.Stack) error {
		return stack.Initialize.Add(consumedCapacityMiddleware{}, middleware.Before)
	})
}

type consumedCapacityMiddleware struct{}

func (consumedCapacityMiddleware) ID() string { return "SemaConsumedCapacity" }

func (consumedCapacityMiddleware) HandleInitialize(ctx context.Context, in middleware.InitializeInput, next middleware.InitializeHandler) (middleware.InitializeOutput, middleware.Metadata, error) {
	capacity, ok := ctx.Value(consumedCapacityKey{}).(*consumedCapacity)
	if !ok {
		return next.HandleInitialize(ctx, in)
	}
	in.Parameters = requestTotalCapacity(in.Parameters)
	out, metadata, err := next.HandleInitialize(ctx, in)
	if err == nil {
		capacity.add(reportedCapacity(out.Result))
	}
	return out, metadata, err
}

// requestTotalCapacity returns a copy of an operation's input that asks for
// its total consumed capacity, leaving the caller's input untouched.
func requestTotalCapacity(parameters any) any {
	total := types.ReturnConsumedCapacityTotal
	switch input := parameters.(type) {
	case *dynamodb.GetItemInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	case *dynamodb.BatchGetItemInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	case *dynamodb.QueryInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	case *dynamodb.ScanInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	case *dynamodb.TransactGetItemsInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	case *dynamodb.PutItemInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	case *dynamodb.UpdateItemInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	case *dynamodb.DeleteItemInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	case *dynamodb.BatchWriteItemInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	case *dynamodb.TransactWriteItemsInput:
		copied := *input
		copied.ReturnConsumedCapacity = total
		return &copied
	}
	return parameters
}

// reportedCapacity reads the units an operation's output reports. With TOTAL,
// DynamoDB reports CapacityUnits and may leave ReadCapacityUnits and
// WriteCapacityUnits unset, so CapacityUnits counts as reads or writes by the
// kind of operation.
func reportedCapacity(result any) (read, write float64) {
	switch output := result.(type) {
	case *dynamodb.GetItemOutput:
		return readUnits(output.ConsumedCapacity)
	case *dynamodb.BatchGetItemOutput:
		return sumUnits(output.ConsumedCapacity, readUnits)
	case *dynamodb.QueryOutput:
		return readUnits(output.ConsumedCapacity)
	case *dynamodb.ScanOutput:
		return readUnits(output.ConsumedCapacity)
	case *dynamodb.TransactGetItemsOutput:
		return sumUnits(output.ConsumedCapacity, readUnits)
	case *dynamodb.PutItemOutput:
		return writeUnits(output.ConsumedCapacity)
	case *dynamodb.UpdateItemOutput:
		return writeUnits(output.ConsumedCapacity)
	case *dynamodb.DeleteItemOutput:
		return writeUnits(output.ConsumedCapacity)
	case *dynamodb.BatchWriteItemOutput:
		return sumUnits(output.ConsumedCapacity, writeUnits)
	case *dynamodb.TransactWriteItemsOutput:
		return sumUnits(output.ConsumedCapacity, writeUnits)
	}
	return 0, 0
}

// readUnits classifies a read operation's reported units: the split fields
// when DynamoDB sends them, else CapacityUnits as reads.
func readUnits(consumed *types.ConsumedCapacity) (read, write float64) {
	if split, ok := splitUnits(consumed); ok {
		return split.read, split.write
	}
	return unitsOrZero(consumed.CapacityUnits), 0
}

// writeUnits is readUnits for a write operation.
func writeUnits(consumed *types.ConsumedCapacity) (read, write float64) {
	if split, ok := splitUnits(consumed); ok {
		return split.read, split.write
	}
	return 0, unitsOrZero(consumed.CapacityUnits)
}

// splitUnits returns the ReadCapacityUnits and WriteCapacityUnits DynamoDB
// reported, if it reported either. A nil report counts as zero of each.
func splitUnits(consumed *types.ConsumedCapacity) (units struct{ read, write float64 }, ok bool) {
	if consumed == nil {
		return units, true
	}
	if consumed.ReadCapacityUnits == nil && consumed.WriteCapacityUnits == nil {
		return units, false
	}
	units.read, units.write = unitsOrZero(consumed.ReadCapacityUnits), unitsOrZero(consumed.WriteCapacityUnits)
	return units, true
}

func sumUnits(consumed []types.ConsumedCapacity, units func(*types.ConsumedCapacity) (float64, float64)) (read, write float64) {
	for i := range consumed {
		r, w := units(&consumed[i])
		read, write = read+r, write+w
	}
	return read, write
}

func unitsOrZero(units *float64) float64 {
	if units == nil {
		return 0
	}
	return *units
}
