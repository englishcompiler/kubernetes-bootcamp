# For building the course's demo application on your own machine:
#   docker build -t bootcamp/app:v1 images/app
# The site itself builds this image without Docker (see scripts/registry.mjs).
FROM golang:1.24 AS build
WORKDIR /src
COPY go.mod main.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /app .

FROM busybox:1.37
COPY --from=build /app /app
USER 65534:65534
ENV VERSION=v1 COLOR=blue
EXPOSE 8080
ENTRYPOINT ["/app"]
