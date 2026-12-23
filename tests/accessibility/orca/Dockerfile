FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    firefox-esr orca at-spi2-core dbus-x11 speech-dispatcher speech-dispatcher-espeak-ng \
    pulseaudio pulseaudio-utils xvfb xauth xdotool openbox python3 fonts-noto-cjk locales \
    x11-utils ca-certificates \
    && sed -i 's/^# en_US.UTF-8 UTF-8/en_US.UTF-8 UTF-8/' /etc/locale.gen \
    && locale-gen \
    && useradd --create-home --uid 1000 reader
USER reader
WORKDIR /home/reader
