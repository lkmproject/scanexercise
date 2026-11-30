package jobs

import (
	"context"
	"encoding/json"
	"log"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/lambda"
	"github.com/aws/aws-sdk-go-v2/service/lambda/types"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
)

type RunEvent struct {
	JobID string `json:"job_id"`
}

func JobIDFromQueueBody(body string) string {
	body = strings.TrimSpace(body)
	if body == "" {
		return ""
	}
	var event RunEvent
	if err := json.Unmarshal([]byte(body), &event); err != nil {
		return ""
	}
	if !jobIDPattern.MatchString(event.JobID) {
		return ""
	}
	return event.JobID
}

func fifoSendInput(queueURL, jobID string) (*sqs.SendMessageInput, error) {
	payload, err := json.Marshal(RunEvent{JobID: jobID})
	if err != nil {
		return nil, err
	}
	return &sqs.SendMessageInput{
		QueueUrl:               aws.String(queueURL),
		MessageBody:            aws.String(string(payload)),
		MessageGroupId:         aws.String(JobsQueueGroup),
		MessageDeduplicationId: aws.String(jobID),
	}, nil
}

func NewSQSStarter(queueURL string, cfg aws.Config) func(jobID string) error {
	client := sqs.NewFromConfig(cfg)
	return func(jobID string) error {
		input, err := fifoSendInput(queueURL, jobID)
		if err != nil {
			return err
		}
		log.Printf("sqs send job=%s queue=%s group=%s", jobID, queueURL, JobsQueueGroup)
		_, err = client.SendMessage(context.Background(), input)
		if err != nil {
			log.Printf("sqs send failed job=%s: %v", jobID, err)
			return err
		}
		log.Printf("sqs send ok job=%s", jobID)
		return nil
	}
}

func NewLambdaStarter(functionName string, cfg aws.Config) func(jobID string) error {
	client := lambda.NewFromConfig(cfg)
	return func(jobID string) error {
		payload, err := json.Marshal(RunEvent{JobID: jobID})
		if err != nil {
			return err
		}
		log.Printf("async invoke job=%s fn=%s", jobID, functionName)
		_, err = client.Invoke(context.Background(), &lambda.InvokeInput{
			FunctionName:   aws.String(functionName),
			InvocationType: types.InvocationTypeEvent,
			Payload:        payload,
		})
		if err != nil {
			log.Printf("async invoke failed job=%s: %v", jobID, err)
			return err
		}
		log.Printf("async invoke ok job=%s", jobID)
		return nil
	}
}
