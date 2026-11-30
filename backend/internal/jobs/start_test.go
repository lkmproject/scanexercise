package jobs

import "testing"

func TestFifoSendInput(t *testing.T) {
	jobID := "0123456789abcdef0123456789abcdef"
	input, err := fifoSendInput(JobsQueueURL, jobID)
	if err != nil {
		t.Fatal(err)
	}
	if *input.QueueUrl != JobsQueueURL {
		t.Fatalf("queue %s", *input.QueueUrl)
	}
	if *input.MessageGroupId != JobsQueueGroup {
		t.Fatalf("group %s", *input.MessageGroupId)
	}
	if *input.MessageDeduplicationId != jobID {
		t.Fatalf("dedup %s", *input.MessageDeduplicationId)
	}
	if JobIDFromQueueBody(*input.MessageBody) != jobID {
		t.Fatalf("body %s", *input.MessageBody)
	}
}

func TestJobIDFromQueueBody(t *testing.T) {
	got := JobIDFromQueueBody(`{"job_id":"0123456789abcdef0123456789abcdef"}`)
	if got != "0123456789abcdef0123456789abcdef" {
		t.Fatalf("got %q", got)
	}
	if JobIDFromQueueBody("") != "" {
		t.Fatal("empty")
	}
	if JobIDFromQueueBody(`{"job_id":"nope"}`) != "" {
		t.Fatal("invalid id")
	}
	if JobIDFromQueueBody("{") != "" {
		t.Fatal("bad json")
	}
}
