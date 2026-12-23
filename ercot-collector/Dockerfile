FROM denoland/deno:alpine AS collector-test
WORKDIR /src/app

ENV DENO_DIR=/deno-dir

ADD deps.ts fixed_interval.ts ./
RUN --mount=type=cache,target=/deno-cache,sharing=locked DENO_DIR=/deno-cache deno cache --allow-import deps.ts \
    && mkdir -p /deno-dir \
    && cp -a /deno-cache/. /deno-dir/

ADD *.ts ./
RUN --mount=type=cache,target=/deno-cache,sharing=locked DENO_DIR=/deno-cache deno cache --allow-import mod.ts \
    && mkdir -p /deno-dir \
    && cp -a /deno-cache/. /deno-dir/

ADD fixtures ./fixtures
RUN deno test --allow-net=127.0.0.1 --allow-read --allow-env --cached-only

ENTRYPOINT ["deno", "run", "--allow-net", "--allow-env", "--cached-only", "--no-check", "mod.ts"]
