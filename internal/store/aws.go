package store

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// FromEnv builds the Store from the Lambda environment. options adjust its
// DynamoDB client, such as the API's consumed-capacity measurement.
func FromEnv(ctx context.Context, options ...func(*dynamodb.Options)) (*Store, aws.Config, error) {
	table, bucket := os.Getenv("TABLE_NAME"), os.Getenv("CONTENT_BUCKET")
	if table == "" {
		return nil, aws.Config{}, fmt.Errorf("TABLE_NAME is required")
	}
	config, err := config.LoadDefaultConfig(ctx)
	if err != nil {
		return nil, aws.Config{}, err
	}
	repository := New(dynamodb.NewFromConfig(config, options...), s3.NewFromConfig(config), table, bucket, os.Getenv("CONTENT_BASE_URL"))
	repository.legacyReadFallback = strings.EqualFold(strings.TrimSpace(os.Getenv("LEGACY_READ_FALLBACK")), "true")
	return repository, config, nil
}
