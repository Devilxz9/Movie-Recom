```groovy
pipeline {
    agent any

    stages {

        stage('Pull Latest Code') {
            steps {
                sh 'git pull origin main'
            }
        }

        stage('Build Docker Image') {
            steps {
                sh '''
                    docker build \
                    -t devilxz9/devilxz9:movie-recom-${BUILD_NUMBER} .
                '''
            }
        }

        stage('Push Docker Image') {
            steps {
                withCredentials([usernamePassword(
                    credentialsId: 'dockerhub-credentials',
                    usernameVariable: 'DOCKER_USER',
                    passwordVariable: 'DOCKER_TOKEN'
                )]) {
                    sh '''
                        echo "$DOCKER_TOKEN" | docker login \
                        --username "$DOCKER_USER" --password-stdin

                        docker push devilxz9/devilxz9:movie-recom-${BUILD_NUMBER}
                    '''
                }
            }
        }

        stage('Deploy to EKS') {
            steps {
                withCredentials([
                    string(credentialsId: 'aws-access-key-id',
                           variable: 'AWS_ACCESS_KEY_ID'),
                    string(credentialsId: 'AWS_SECRET_ACCESS_KEY',
                           variable: 'AWS_SECRET_ACCESS_KEY'),
                    string(credentialsId: 'AWS_DEFAULT_REGION',
                           variable: 'AWS_DEFAULT_REGION')
                ]) {
                    sh '''
                        aws eks update-kubeconfig \
                        --region ap-southeast-2 \
                        --name movierecom-eks

                        kubectl apply -f - <<EOF
apiVersion: apps/v1
kind: Deployment
metadata:
  name: movierecom-deployment
spec:
  replicas: 1
  selector:
    matchLabels:
      app: movierecom
  template:
    metadata:
      labels:
        app: movierecom
    spec:
      containers:
        - name: movierecom
          image: devilxz9/devilxz9:movie-recom-${BUILD_NUMBER}
          imagePullPolicy: Always
          ports:
            - containerPort: 3000
EOF

                        kubectl rollout status deployment/movierecom-deployment \
                        --timeout=180s

                        kubectl get pods -o wide
                    '''
                }
            }
        }
    }
}
```