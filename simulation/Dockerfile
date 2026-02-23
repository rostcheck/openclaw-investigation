FROM node:22-alpine
WORKDIR /sim
COPY harness/ harness/
COPY scenarios/ scenarios/
COPY workspace/ workspace/
RUN npm install -g tsx
CMD ["tsx", "harness/run-scenario.ts", "--all"]
