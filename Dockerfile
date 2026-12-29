FROM node:24.24.0-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS client
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web ./
RUN npm run check && npm run build

FROM golang:1.27.5@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS server
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=client /web/dist web/dist
RUN CGO_ENABLED=0 go build -o /neod ./cmd/neod && mkdir /data

FROM scratch
COPY --from=server /neod /neod
# To recognise the push services of the browsers.
COPY --from=server /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
# A new volume takes the owner from here.
COPY --from=server --chown=65532:65532 /data /data
USER 65532:65532
WORKDIR /data
ENTRYPOINT ["/neod"]
