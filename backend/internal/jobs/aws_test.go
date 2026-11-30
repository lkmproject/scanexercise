package jobs

import "testing"

func TestJobPK(t *testing.T) {
	got := jobPK("abc")
	want := "PROJECT#scanexercise#JOB#abc"
	if got != want {
		t.Fatalf("got %s want %s", got, want)
	}
}

func TestS3Key(t *testing.T) {
	if got := s3Key("abc", "input/0.jpg"); got != "jobs/abc/input/0.jpg" {
		t.Fatalf("got %s", got)
	}
}

func TestJobsQueueURL(t *testing.T) {
	if JobsQueue != "scanexercise-jobs.fifo" {
		t.Fatalf("queue %s", JobsQueue)
	}
	if JobsQueueGroup != "textin" {
		t.Fatalf("group %s", JobsQueueGroup)
	}
	if JobsQueueURL != "https://sqs.ap-southeast-1.amazonaws.com/555241810534/scanexercise-jobs.fifo" {
		t.Fatalf("url %s", JobsQueueURL)
	}
}
