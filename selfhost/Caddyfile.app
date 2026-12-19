# HTTPS for the Docker image when it uses a bucket elsewhere (docs/SELF-HOSTING.md): the app only.
{
	admin off
	# Caddy's own authority, used only for localhost, is not added to the container's trust store.
	skip_install_trust
	servers {
		protocols h1 h2
	}
}

{$APP_SITE} {
	reverse_proxy 127.0.0.1:8080
}
