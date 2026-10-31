use nexora::web::start_server;

fn main() {
    // Before the async runtime starts its threads: both of these set
    // environment variables, which isn't safe once other threads run.
    dotenv::from_filename(".env.development").ok();
    nexora::secrets::load_from_files();
    run();
}

#[tokio::main]
async fn run() {
    env_logger::init_from_env(env_logger::Env::new().default_filter_or("info"));
    nexora::defaults::log_fallbacks();

    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port: u16 = std::env::var("PORT")
        .unwrap_or_else(|_| "8080".to_string())
        .parse()
        .expect("PORT must be a number");

    if let Err(e) = start_server(&host, port).await {
        eprintln!("Server error: {}", e);
        std::process::exit(1);
    }
}
