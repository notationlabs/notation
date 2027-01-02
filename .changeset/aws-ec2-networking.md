---
"@notation/aws": minor
---

Add EC2 networking as an optional AWS service, with the package `@notation/blueprints-aws-ec2`. Import these classes from `@notation/aws/resources/ec2`:

- `EC2Vpc`, `EC2Subnet` and `EC2InternetGateway`
- `EC2RouteTable`, `EC2Route` and `EC2RouteTableAssociation`
- `EC2SecurityGroup` and `EC2SecurityGroupRule`

Deploy never takes over an existing network resource. None of them has a Blood version.
