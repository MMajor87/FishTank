FROM alpine:3.24
RUN apk add --no-cache iptables
COPY egress.sh /egress.sh
RUN chmod +x /egress.sh
CMD ["/egress.sh"]
