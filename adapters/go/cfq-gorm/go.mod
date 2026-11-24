module github.com/awslabs/constructs-for-quicksight/adapters/go/cfq-gorm

go 1.26.0

require (
	github.com/aws/jsii-runtime-go v1.142.0
	github.com/awslabs/constructs-for-quicksight-go/cfqcore v0.0.0
	github.com/awslabs/constructs-for-quicksight/adapters/go/cfqwire v0.0.0
	gorm.io/gorm v1.25.12
)

require (
	github.com/Masterminds/semver/v3 v3.5.0 // indirect
	github.com/aws/constructs-go/constructs/v10 v10.0.0 // indirect
	github.com/fatih/color v1.19.0 // indirect
	github.com/jinzhu/inflection v1.0.0 // indirect
	github.com/jinzhu/now v1.1.5 // indirect
	github.com/mattn/go-colorable v0.1.14 // indirect
	github.com/mattn/go-isatty v0.0.24 // indirect
	github.com/yuin/goldmark v1.7.16 // indirect
	golang.org/x/lint v0.0.0-20241112194109-818c5a804067 // indirect
	golang.org/x/mod v0.42.0 // indirect
	golang.org/x/sync v0.24.0 // indirect
	golang.org/x/sys v0.49.0 // indirect
	golang.org/x/telemetry v0.0.0-20261009151841-97e8ea77aa2a // indirect
	golang.org/x/text v0.14.0 // indirect
	golang.org/x/tools v0.52.0 // indirect
	golang.org/x/tools/cmd/godoc v0.1.0-deprecated // indirect
	golang.org/x/tools/godoc v0.1.0-deprecated // indirect
)

replace github.com/awslabs/constructs-for-quicksight-go/cfqcore => ../../../packages/core/dist/go/cfqcore

replace github.com/awslabs/constructs-for-quicksight/adapters/go/cfqwire => ../cfqwire
