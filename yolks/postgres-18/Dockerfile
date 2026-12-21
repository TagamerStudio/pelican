# Based on the pelican-eggs/yolks Postgres image (MIT).
# ----------------------------------
# Environment: Postgres DB
# ----------------------------------
FROM --platform=$TARGETOS/$TARGETARCH postgres:18-alpine

LABEL author="TagamerStudio" maintainer="TagamerStudio" org.opencontainers.image.source="https://github.com/TagamerStudio/pelican-eggs"

# Keep the install container and runtime image aligned on UID/GID 1000.
RUN addgroup -g 1000 container \
    && adduser -D -u 1000 -G container -h /home/container container

RUN     apk add --no-cache tini curl iproute2 ca-certificates fontconfig git openssl sqlite tar tzdata
USER container
ENV HOME=/home/container
WORKDIR /home/container

STOPSIGNAL SIGINT

COPY        --chown=container:container entrypoint.sh /entrypoint.sh
RUN         chmod +x /entrypoint.sh
ENTRYPOINT    ["/sbin/tini", "-g", "--"]
CMD         ["/entrypoint.sh"]
