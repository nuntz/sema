package vectorstore

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3vectors"
	"github.com/aws/aws-sdk-go-v2/service/s3vectors/document"
	"github.com/aws/aws-sdk-go-v2/service/s3vectors/types"
)

type s3VectorsAPI interface {
	PutVectors(context.Context, *s3vectors.PutVectorsInput, ...func(*s3vectors.Options)) (*s3vectors.PutVectorsOutput, error)
	DeleteVectors(context.Context, *s3vectors.DeleteVectorsInput, ...func(*s3vectors.Options)) (*s3vectors.DeleteVectorsOutput, error)
	GetVectors(context.Context, *s3vectors.GetVectorsInput, ...func(*s3vectors.Options)) (*s3vectors.GetVectorsOutput, error)
	QueryVectors(context.Context, *s3vectors.QueryVectorsInput, ...func(*s3vectors.Options)) (*s3vectors.QueryVectorsOutput, error)
	ListVectors(context.Context, *s3vectors.ListVectorsInput, ...func(*s3vectors.Options)) (*s3vectors.ListVectorsOutput, error)
}

type S3 struct {
	client s3VectorsAPI
	bucket string
	index  string
}

const (
	putVectorsLimit           = 500
	putVectorsPayloadLimit    = 20 << 20
	putVectorsRequestOverhead = 1024
	getVectorsLimit           = 100
)

func NewS3(client s3VectorsAPI, bucket, index string) *S3 {
	return &S3{client: client, bucket: bucket, index: index}
}

func (s *S3) Put(ctx context.Context, record Record) error {
	return s.PutBatch(ctx, []Record{record})
}

func (s *S3) PutBatch(ctx context.Context, records []Record) error {
	vectors := make([]types.PutInputVector, 0, len(records))
	sizes := make([]int, 0, len(records))
	positions := make(map[string]int, len(records))
	for index, record := range records {
		vector, size, err := putInputVector(record)
		if err != nil {
			return fmt.Errorf("vector %d: %w", index, err)
		}
		if size+putVectorsRequestOverhead > putVectorsPayloadLimit {
			return fmt.Errorf("vector %d exceeds PutVectors payload limit", index)
		}
		// SQS may deliver the same item more than once in one batch.
		if position, exists := positions[record.Key]; exists {
			vectors[position], sizes[position] = vector, size
		} else {
			positions[record.Key] = len(vectors)
			vectors = append(vectors, vector)
			sizes = append(sizes, size)
		}
	}
	for offset := 0; offset < len(vectors); {
		end, payloadSize := offset, putVectorsRequestOverhead
		for end < len(vectors) && end-offset < putVectorsLimit && payloadSize+sizes[end]+1 <= putVectorsPayloadLimit {
			payloadSize += sizes[end] + 1
			end++
		}
		if _, err := s.client.PutVectors(ctx, &s3vectors.PutVectorsInput{
			VectorBucketName: aws.String(s.bucket), IndexName: aws.String(s.index), Vectors: vectors[offset:end],
		}); err != nil {
			return err
		}
		offset = end
	}
	return nil
}

func putInputVector(record Record) (types.PutInputVector, int, error) {
	if record.Key == "" || len(record.Data) == 0 {
		return types.PutInputVector{}, 0, fmt.Errorf("vector key and data are required")
	}
	metadata := map[string]any{
		"user_id": record.UserID, "kind": string(record.Kind), "feed_id": record.FeedID,
		"published_ts": record.PublishedTS, "title": record.Title,
	}
	if record.Kind == KindLive {
		metadata["expires_ts"] = record.ExpiresTS
	}
	encoded, err := json.Marshal(map[string]any{
		"key": record.Key, "data": map[string]any{"float32": record.Data}, "metadata": metadata,
	})
	if err != nil {
		return types.PutInputVector{}, 0, fmt.Errorf("encode vector payload: %w", err)
	}
	return types.PutInputVector{
		Key: aws.String(record.Key), Data: &types.VectorDataMemberFloat32{Value: record.Data}, Metadata: document.NewLazyDocument(metadata),
	}, len(encoded), nil
}

func (s *S3) Delete(ctx context.Context, key string) error {
	_, err := s.client.DeleteVectors(ctx, &s3vectors.DeleteVectorsInput{
		VectorBucketName: aws.String(s.bucket), IndexName: aws.String(s.index), Keys: []string{key},
	})
	return err
}

func (s *S3) Get(ctx context.Context, key string) ([]float32, error) {
	vectors, err := s.GetBatch(ctx, []string{key})
	if err != nil {
		return nil, err
	}
	vector, ok := vectors[key]
	if !ok {
		return nil, ErrNotFound
	}
	return vector, nil
}

// GetBatch returns every requested vector that exists, chunking requests at
// the S3 Vectors GetVectors service limit. Missing keys are omitted.
func (s *S3) GetBatch(ctx context.Context, keys []string) (map[string][]float32, error) {
	unique := make([]string, 0, len(keys))
	seen := make(map[string]bool, len(keys))
	for _, key := range keys {
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		unique = append(unique, key)
	}
	result := make(map[string][]float32, len(unique))
	for offset := 0; offset < len(unique); offset += getVectorsLimit {
		end := min(offset+getVectorsLimit, len(unique))
		output, err := s.client.GetVectors(ctx, &s3vectors.GetVectorsInput{
			VectorBucketName: aws.String(s.bucket), IndexName: aws.String(s.index), Keys: unique[offset:end], ReturnData: true,
		})
		if err != nil {
			return nil, fmt.Errorf("get vectors %d-%d: %w", offset, end, err)
		}
		for _, candidate := range output.Vectors {
			key := aws.ToString(candidate.Key)
			data, ok := candidate.Data.(*types.VectorDataMemberFloat32)
			if key == "" || !ok || len(data.Value) == 0 {
				continue
			}
			result[key] = append([]float32(nil), data.Value...)
		}
	}
	return result, nil
}

func (s *S3) Query(ctx context.Context, userID string, vector []float32, limit int, now int64) ([]Match, error) {
	if userID == "" {
		return nil, fmt.Errorf("vector query user is required")
	}
	if limit < 1 {
		return []Match{}, nil
	}
	filter := map[string]any{"$or": []any{
		map[string]any{"kind": map[string]any{"$eq": string(KindArchive)}},
		map[string]any{"expires_ts": map[string]any{"$gt": now}},
	}}
	filter = map[string]any{"$and": []any{map[string]any{"user_id": map[string]any{"$eq": userID}}, filter}}
	output, err := s.client.QueryVectors(ctx, &s3vectors.QueryVectorsInput{
		VectorBucketName: aws.String(s.bucket), IndexName: aws.String(s.index), TopK: aws.Int32(int32(limit)),
		QueryVector: &types.VectorDataMemberFloat32{Value: vector}, Filter: document.NewLazyDocument(filter), ReturnDistance: true,
	})
	if err != nil {
		return nil, err
	}
	matches := make([]Match, 0, len(output.Vectors))
	for _, candidate := range output.Vectors {
		if candidate.Key == nil || candidate.Distance == nil || !strings.HasPrefix(*candidate.Key, Key(userID, "")) {
			continue
		}
		matches = append(matches, Match{Key: strings.TrimPrefix(*candidate.Key, Key(userID, "")), Similarity: Similarity(*candidate.Distance), UnroundedSimilarity: unrounded(*candidate.Distance)})
	}
	return matches, nil
}

type vectorMetadata struct {
	Kind      string `json:"kind"`
	ExpiresTS int64  `json:"expires_ts"`
}

func (s *S3) Cleanup(ctx context.Context, now int64) (int, int, error) {
	deleted, size := 0, 0
	var token *string
	for {
		output, err := s.client.ListVectors(ctx, &s3vectors.ListVectorsInput{
			VectorBucketName: aws.String(s.bucket), IndexName: aws.String(s.index), NextToken: token,
			MaxResults: aws.Int32(500), ReturnMetadata: true,
		})
		if err != nil {
			return deleted, size, err
		}
		size += len(output.Vectors)
		keys := make([]string, 0)
		for _, candidate := range output.Vectors {
			if candidate.Key == nil || candidate.Metadata == nil {
				continue
			}
			var metadata vectorMetadata
			encoded, err := candidate.Metadata.MarshalSmithyDocument()
			if err != nil {
				return deleted, size, err
			}
			if err := json.Unmarshal(encoded, &metadata); err != nil {
				return deleted, size, err
			}
			if metadata.Kind == string(KindLive) && metadata.ExpiresTS < now {
				keys = append(keys, *candidate.Key)
			}
		}
		if len(keys) > 0 {
			if _, err := s.client.DeleteVectors(ctx, &s3vectors.DeleteVectorsInput{
				VectorBucketName: aws.String(s.bucket), IndexName: aws.String(s.index), Keys: keys,
			}); err != nil {
				return deleted, size, err
			}
			deleted += len(keys)
		}
		token = output.NextToken
		if token == nil || *token == "" {
			return deleted, size, nil
		}
	}
}
